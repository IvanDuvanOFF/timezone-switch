use super::support::*;
use crate::{
    orchestration as flow,
    preferences::{Data, Prefs},
    region::UserRegion,
    zones::{City, Snapshot, SystemZone},
};
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Barrier, Mutex,
    },
};

type Log = Arc<Mutex<Vec<String>>>;

mod tray_regressions {
    use super::*;
    use flow::{Panel, PanelEffect};
    use std::sync::{mpsc, TryLockError};
    use std::time::Duration;

    const A: &str = "city:gn:590031";
    const B: &str = "city:gn:593116";
    const CANCELLED: Result<(), &str> = Err("cancelled");

    fn owner(p: &Panel) -> Option<u32> {
        p.request.as_ref().map(|r| r.token)
    }

    fn opened(effect: PanelEffect, expected: &str) -> u32 {
        match effect {
            PanelEffect::Open { token, target } => {
                assert_eq!(target, expected);
                token
            }
            _ => panic!("missing Open for {expected}"),
        }
    }

    fn offer(p: &mut Panel, pending: &AtomicBool, target: &str) -> u32 {
        let before = owner(p);
        let token = opened(p.open(pending, target, None), target);
        assert_ne!(before, Some(token));
        assert_eq!(owner(p), before);
        token
    }

    fn seed(pending: &AtomicBool, visible: bool) -> (Panel, u32) {
        let mut p = Panel::default();
        assert!(p.ready().is_none());
        assert_eq!(owner(&p), None);
        if visible {
            let s = opened(p.open(pending, "search", None), "search");
            assert_eq!(owner(&p), Some(s));
        }
        let a = offer(&mut p, pending, A);
        assert_eq!(p.accept_city(pending, a), Ok(()));
        assert_eq!(owner(&p), Some(a));
        assert!(!pending.load(SeqCst));
        (p, a)
    }

    fn finish(pending: &AtomicBool, id: &'static str, success: bool) {
        assert!(pending.load(SeqCst));
        let log = Log::default();
        let e = effects(pending, log.clone(), None);
        let mut initial = fixture();
        initial.favorites = vec![NARVA_ID.into()];
        let data = Mutex::new(initial);
        let code = if id == NARVA_ID { "EE" } else { "LT" };
        let z = Zone(FakeZone::new(vec![
            ZoneStep::snapshot_ok(gmt()),
            if success { ZoneStep::set_ok(FLE) } else { ZoneStep::set_err(FLE, "write") },
            ZoneStep::snapshot_ok(if success { fixture_snapshot() } else { gmt() }),
        ]), log.clone());
        let r = Region(FakeRegion::new(if success {
            vec![RegionStep::read_ok("GB"), RegionStep::set_ok(code), RegionStep::read_ok(code)]
        } else { vec![] }), log.clone());
        let result = flow::apply(&data, &z, &r, id.into(), |saved| {
            assert!(pending.load(SeqCst));
            assert_eq!(saved.recent, [id, LONDON_ID]);
            record(&log, "save");
            Ok(())
        });
        assert_eq!(flow::complete(pending, result, &e), if success { Ok(()) } else { Err("write") });
        let mut expected = vec!["ZR".to_owned(), format!("ZW:{FLE}"), "ZR".to_owned()];
        if success {
            expected.extend(["RR".into(), format!("RW:{code}"), "RR".into(), "save".into()]);
        }
        expected.push("menu:pending=true".into());
        if success {
            expected.extend(["hide".into(), format!("notification:{id}:en")]);
        }
        assert_eq!(*log.lock().unwrap(), expected);
        assert!(!pending.load(SeqCst));
        z.0.assert_exhausted();
        r.0.assert_exhausted();
    }

    // TC-007-R1-01. Q is a Vue-only outcome. Repeat the paired native history independently.
    fn recovery(visible: bool, fresh: bool) {
        let pending = AtomicBool::new(false);
        let (mut p, a) = seed(&pending, visible);
        assert_eq!(p.begin_apply(&pending, a), Ok(()));
        assert!(pending.load(SeqCst));
        assert!(matches!(p.open(&pending, B, None), PanelEffect::None));
        assert_eq!(owner(&p), Some(a));
        finish(&pending, NARVA_ID, false);
        assert_eq!(owner(&p), Some(a));
        let b1 = offer(&mut p, &pending, B);
        let latest = if visible { b1 } else {
            let b2 = offer(&mut p, &pending, B);
            assert_ne!(b1, b2);
            assert_eq!(p.accept_city(&pending, b1), CANCELLED);
            b2
        };
        assert_eq!(owner(&p), Some(a));
        let (token, id) = if fresh {
            let c = offer(&mut p, &pending, B);
            assert!(c != latest && c != b1);
            assert_eq!(p.accept_city(&pending, latest), CANCELLED);
            assert_eq!(owner(&p), Some(a));
            assert_eq!(p.accept_city(&pending, c), Ok(()));
            assert_eq!(owner(&p), Some(c));
            assert_eq!(p.begin_apply(&pending, a), CANCELLED);
            (c, VILNIUS_ID)
        } else { (a, NARVA_ID) };
        assert_eq!(p.begin_apply(&pending, token), Ok(()));
        assert_eq!(owner(&p), Some(token));
        finish(&pending, id, true);
        assert_eq!(p.accept_city(&pending, latest), CANCELLED);
        assert_eq!(owner(&p), Some(token));
    }

    macro_rules! schedule {
        ($name:ident, $body:expr) => {
            #[test]
            fn $name() { $body }
        };
    }
    schedule!(r1_01_hidden_rows_retry, recovery(false, false));
    schedule!(r1_01_hidden_rows_fresh, recovery(false, true));
    schedule!(r1_01_hidden_rejected_retry, recovery(false, false));
    schedule!(r1_01_hidden_rejected_fresh, recovery(false, true));
    schedule!(r1_01_visible_rows_retry, recovery(true, false));
    schedule!(r1_01_visible_rows_fresh, recovery(true, true));
    schedule!(r1_01_visible_rejected_retry, recovery(true, false));
    schedule!(r1_01_visible_rejected_fresh, recovery(true, true));

    #[derive(Clone, Copy, PartialEq)]
    enum Rival { Settings, City, Accept, Toggle(bool) }

    enum Decision {
        Begin(Result<(), &'static str>),
        Claim(Result<(), &'static str>),
        Effect(PanelEffect),
    }

    // TC-007-R2-01. The loser acknowledges actual lock contention before either decision.
    fn race(rival: Rival, begin_first: bool) {
        let pending = AtomicBool::new(false);
        let (mut p, a) = seed(&pending, false);
        let offered = (rival == Rival::Accept).then(|| offer(&mut p, &pending, B));
        let shared = Arc::new(Mutex::new(p));
        let decide = |p: &mut Panel, begin: bool| {
            let result = if begin {
                Decision::Begin(p.begin_apply(&pending, a))
            } else {
                match rival {
                    Rival::Settings => Decision::Effect(p.open(&pending, "settings", None)),
                    Rival::City => Decision::Effect(p.open(&pending, B, None)),
                    Rival::Accept => Decision::Claim(p.accept_city(&pending, offered.unwrap())),
                    Rival::Toggle(visible) => Decision::Effect(p.toggle(&pending, visible)),
                }
            };
            (result, owner(p), pending.load(SeqCst))
        };
        let (first, second) = std::thread::scope(|scope| {
            let (signals, receive) = mpsc::channel();
            let (held, wait_held) = mpsc::channel();
            let timeout = Duration::from_secs(5);
            let panel = &shared;
            let winner = scope.spawn(move || {
                receive.recv_timeout(timeout).unwrap();
                let mut guard = panel.lock().unwrap();
                held.send(()).unwrap();
                receive.recv_timeout(timeout).unwrap();
                decide(&mut guard, begin_first)
            });
            let loser = scope.spawn(move || {
                signals.send(()).unwrap();
                wait_held.recv_timeout(timeout).unwrap();
                assert!(matches!(panel.try_lock(), Err(TryLockError::WouldBlock)));
                signals.send(()).unwrap();
                let mut guard = panel.lock().unwrap();
                decide(&mut guard, !begin_first)
            });
            let one = winner.join();
            let two = loser.join();
            (one.unwrap(), two.unwrap())
        });
        assert_eq!(first.2, begin_first);
        let acquired = begin_first || rival == Rival::City;
        assert_eq!(second.2, acquired);
        let (begin, competing) = if begin_first { (first, second) } else { (second, first) };
        let Decision::Begin(result) = begin.0 else { panic!("missing begin") };
        assert_eq!(result, if acquired { Ok(()) } else { CANCELLED });
        let mut stale = offered;
        let expected = match (begin_first, rival, competing.0) {
            (true, Rival::Accept, Decision::Claim(Err("cancelled"))) => Some(a),
            (true, other, Decision::Effect(PanelEffect::None)) if other != Rival::Accept => Some(a),
            (false, Rival::Accept, Decision::Claim(Ok(()))) => offered,
            (false, Rival::Toggle(true), Decision::Effect(PanelEffect::Hide)) => None,
            (false, Rival::City, Decision::Effect(effect)) => {
                stale = Some(opened(effect, B));
                assert_ne!(stale, Some(a));
                Some(a)
            }
            (false, Rival::Settings | Rival::Toggle(false), Decision::Effect(effect)) => {
                let x = opened(effect, if rival == Rival::Settings { "settings" } else { "search" });
                assert_ne!(x, a);
                Some(x)
            }
            _ => panic!("unexpected competing decision"),
        };
        assert_eq!(competing.1, expected);
        assert_eq!(begin.1, if begin_first { Some(a) } else { expected });
        let mut p = shared.lock().unwrap();
        assert_eq!(owner(&p), expected);
        if acquired {
            assert_eq!(p.begin_apply(&pending, a), Err("busy"));
            assert_eq!(p.begin_apply(&pending, stale.unwrap_or(0)), CANCELLED);
            assert!(pending.load(SeqCst));
            finish(&pending, NARVA_ID, false);
            if let Some(b) = stale {
                assert_eq!(p.accept_city(&pending, b), CANCELLED);
            }
        } else {
            assert_eq!(p.begin_apply(&pending, a), CANCELLED);
        }
        assert!(!pending.load(SeqCst));
        assert_eq!(owner(&p), expected);
        let c = offer(&mut p, &pending, B);
        assert_ne!(Some(c), stale);
        assert_ne!(c, a);
        assert_eq!(p.accept_city(&pending, c), Ok(()));
        assert_eq!(owner(&p), Some(c));
        assert_eq!(p.begin_apply(&pending, a), CANCELLED);
        assert_eq!(p.begin_apply(&pending, c), Ok(()));
        assert_eq!(p.begin_apply(&pending, c), Err("busy"));
        finish(&pending, VILNIUS_ID, true);
        assert_eq!(owner(&p), Some(c));
    }

    schedule!(r2_01_begin_then_settings, race(Rival::Settings, true));
    schedule!(r2_01_settings_then_begin, race(Rival::Settings, false));
    schedule!(r2_01_begin_then_city, race(Rival::City, true));
    schedule!(r2_01_city_then_begin, race(Rival::City, false));
    schedule!(r2_01_begin_then_accept, race(Rival::Accept, true));
    schedule!(r2_01_accept_then_begin, race(Rival::Accept, false));
    schedule!(r2_01_begin_then_visible, race(Rival::Toggle(true), true));
    schedule!(r2_01_visible_then_begin, race(Rival::Toggle(true), false));
    schedule!(r2_01_begin_then_hidden, race(Rival::Toggle(false), true));
    schedule!(r2_01_hidden_then_begin, race(Rival::Toggle(false), false));

    #[test]
    fn r1_02_offer_boundaries() {
        for action in ["supersede", "dismiss", "search", "accept"] {
            let pending = AtomicBool::new(false);
            let (mut p, a) = seed(&pending, false);
            let b = offer(&mut p, &pending, B);
            assert_eq!(p.begin_apply(&pending, b), CANCELLED);
            assert_eq!(owner(&p), Some(a));
            assert!(!pending.load(SeqCst));
            let expected = match action {
                "dismiss" => {
                    assert!(matches!(p.dismiss(), PanelEffect::Hide));
                    None
                }
                "search" => {
                    let s = opened(p.open(&pending, "search", None), "search");
                    assert!(s != a && s != b);
                    Some(s)
                }
                "accept" => {
                    assert_eq!(p.accept_city(&pending, b), Ok(()));
                    Some(b)
                }
                _ => {
                    let c = offer(&mut p, &pending, B);
                    assert_ne!(b, c);
                    assert_eq!(p.accept_city(&pending, b), CANCELLED);
                    assert_eq!(owner(&p), Some(a));
                    assert_eq!(p.accept_city(&pending, c), Ok(()));
                    assert_eq!(p.accept_city(&pending, c), CANCELLED);
                    Some(c)
                }
            };
            assert_eq!(owner(&p), expected);
            assert_eq!(p.accept_city(&pending, b), CANCELLED);
            assert_eq!(owner(&p), expected);
            assert!(!pending.load(SeqCst));
        }
    }
}

fn record(log: &Log, text: impl Into<String>) {
    log.lock().unwrap().push(text.into());
}
fn fixture() -> Data {
    let mut d = Data::default();
    d.prefs.language = "en".into();
    d.recent = vec![LONDON_ID.into()];
    d.favorites = vec![NARVA_ID.into(), HELSINKI_ID.into(), VILNIUS_ID.into()];
    d
}
fn gmt() -> Snapshot {
    fixture_snapshot_current(GMT, GMT, "12:00", "2026-01-15", 0)
}
struct Zone(FakeZone, Log);
impl SystemZone for Zone {
    fn snapshot(&self) -> Result<Snapshot, &'static str> {
        record(&self.1, "ZR");
        self.0.snapshot()
    }
    fn set(&self, id: &str) -> Result<(), &'static str> {
        record(&self.1, format!("ZW:{id}"));
        self.0.set(id)
    }
}
struct Region(FakeRegion, Log);
impl UserRegion for Region {
    fn read(&self) -> Result<String, &'static str> {
        record(&self.1, "RR");
        self.0.read()
    }
    fn set(&self, code: &str) -> Result<(), &'static str> {
        record(&self.1, format!("RW:{code}"));
        self.0.set(code)
    }
}
struct Effects<'a> {
    log: Log,
    pending: &'a AtomicBool,
    saved: Mutex<Option<Data>>,
    fail: Option<&'static str>,
}
impl Effects<'_> {
    fn save(&self, data: &Data) -> Result<(), &'static str> {
        assert!(self.pending.load(SeqCst));
        assert_eq!(data.recent, [NARVA_ID, LONDON_ID]);
        record(&self.log, "save");
        if self.fail == Some("save") {
            return Err("save");
        }
        *self.saved.lock().unwrap() = Some(data.clone());
        Ok(())
    }
}
impl flow::ApplyEffects for Effects<'_> {
    fn refresh(&self) {
        record(
            &self.log,
            format!("menu:pending={}", self.pending.load(SeqCst)),
        );
    }
    fn hide(&self) {
        assert!(!self.pending.load(SeqCst));
        record(&self.log, "hide");
    }
    fn notify(&self, city: City, prefs: &Prefs) {
        assert!(!self.pending.load(SeqCst));
        record(
            &self.log,
            format!("notification:{}:{}", city.id, prefs.language),
        );
    }
}
fn effects<'a>(pending: &'a AtomicBool, log: Log, fail: Option<&'static str>) -> Effects<'a> {
    Effects {
        log,
        pending,
        saved: Mutex::new(None),
        fail,
    }
}
fn invoke(
    data: &Mutex<Data>,
    pending: &AtomicBool,
    zone: &Zone,
    region: &Region,
    effects: &Effects<'_>,
    id: &str,
) -> Result<(), &'static str> {
    flow::begin(pending)?;
    let outcome = flow::apply(data, zone, region, id.into(), |d| effects.save(d));
    flow::complete(pending, outcome, effects)
}
fn adapters(log: &Log) -> (Zone, Region) {
    (
        Zone(
            FakeZone::new(vec![
                ZoneStep::snapshot_ok(gmt()),
                ZoneStep::set_ok(FLE),
                ZoneStep::snapshot_ok(fixture_snapshot()),
            ]),
            log.clone(),
        ),
        Region(
            FakeRegion::new(vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_ok("EE"),
                RegionStep::read_ok("EE"),
            ]),
            log.clone(),
        ),
    )
}

#[test]
fn b08_01_verified_apply_save_menu_pending_hide_notification() {
    let pending = AtomicBool::new(false);
    let log = Log::default();
    let data = Mutex::new(fixture());
    let e = effects(&pending, log.clone(), None);
    let (z, r) = adapters(&log);
    assert_eq!(invoke(&data, &pending, &z, &r, &e, NARVA_ID), Ok(()));
    assert_eq!(
        *log.lock().unwrap(),
        [
            "ZR",
            "ZW:FLE Standard Time",
            "ZR",
            "RR",
            "RW:EE",
            "RR",
            "save",
            "menu:pending=true",
            "hide",
            "notification:gn:590031:en"
        ]
    );
    let saved = e.saved.lock().unwrap();
    let saved = saved.as_ref().unwrap();
    assert_eq!(saved.recent, [NARVA_ID, LONDON_ID]);
    assert_eq!(saved.favorites, fixture().favorites);
    assert!(!pending.load(SeqCst));
    z.0.assert_exhausted();
    r.0.assert_exhausted();
}

#[test]
fn b08_02_zone_errors_have_no_region_persistence_or_success_effects() {
    for (id, steps, error) in [
        (
            NARVA_ID,
            vec![
                ZoneStep::snapshot_ok(gmt()),
                ZoneStep::set_err(FLE, "write"),
                ZoneStep::snapshot_ok(gmt()),
            ],
            "write",
        ),
        (
            NARVA_ID,
            vec![
                ZoneStep::snapshot_ok(gmt()),
                ZoneStep::set_ok(FLE),
                ZoneStep::snapshot_ok(gmt()),
            ],
            "mismatch",
        ),
        (NARVA_ID, vec![ZoneStep::snapshot_err("read")], "read"),
        ("invalid-city", vec![], "unknown"),
    ] {
        let pending = AtomicBool::new(false);
        let log = Log::default();
        let data = Mutex::new(fixture());
        let e = effects(&pending, log.clone(), None);
        let z = Zone(FakeZone::new(steps), log.clone());
        let r = Region(FakeRegion::new(vec![]), log.clone());
        assert_eq!(
            invoke(&data, &pending, &z, &r, &e, id),
            Err(error),
            "{error}"
        );
        assert_eq!(data.lock().unwrap().recent, [LONDON_ID]);
        let mut expected = match error {
            "write" | "mismatch" => vec!["ZR", "ZW:FLE Standard Time", "ZR"],
            "read" => vec!["ZR"],
            "unknown" => vec![],
            other => panic!("unexpected case {other}"),
        };
        expected.push("menu:pending=true");
        assert_eq!(*log.lock().unwrap(), expected);
        assert!(e.saved.lock().unwrap().is_none());
        assert!(!log.lock().unwrap().iter().any(|e| e.starts_with("RR")
            || e.starts_with("RW")
            || e == "hide"
            || e.starts_with("notification")));
        assert!(!pending.load(SeqCst));
        assert_eq!(flow::begin(&pending), Ok(()));
        pending.store(false, SeqCst);
        z.0.assert_exhausted();
        r.0.assert_exhausted();
    }
}

#[test]
fn b08_03_partial_region_failure_persists_and_retry_avoids_redundant_zone_write() {
    let pending = AtomicBool::new(false);
    let log = Log::default();
    let data = Mutex::new(fixture());
    let e = effects(&pending, log.clone(), None);
    let z = Zone(
        FakeZone::new(vec![
            ZoneStep::snapshot_ok(gmt()),
            ZoneStep::set_ok(FLE),
            ZoneStep::snapshot_ok(fixture_snapshot()),
            ZoneStep::snapshot_ok(fixture_snapshot()),
        ]),
        log.clone(),
    );
    let r = Region(
        FakeRegion::new(vec![
            RegionStep::read_ok("GB"),
            RegionStep::set_err("EE", "region_write"),
            RegionStep::read_ok("GB"),
            RegionStep::set_ok("EE"),
            RegionStep::read_ok("EE"),
        ]),
        log.clone(),
    );
    assert_eq!(
        invoke(&data, &pending, &z, &r, &e, NARVA_ID),
        Err("region_write")
    );
    assert_eq!(
        *log.lock().unwrap(),
        [
            "ZR",
            "ZW:FLE Standard Time",
            "ZR",
            "RR",
            "RW:EE",
            "save",
            "menu:pending=true"
        ]
    );
    *data.lock().unwrap() = e.saved.lock().unwrap().as_ref().unwrap().clone();
    let view = fixture_snapshot();
    assert_eq!(
        view.active(&data.lock().unwrap().recent).unwrap().id,
        NARVA_ID
    );
    assert_eq!(invoke(&data, &pending, &z, &r, &e, NARVA_ID), Ok(()));
    assert_eq!(data.lock().unwrap().recent, [NARVA_ID, LONDON_ID]);
    let log = log.lock().unwrap();
    assert_eq!(log.iter().filter(|e| e.starts_with("ZW")).count(), 1);
    assert_eq!(log.iter().filter(|e| e.as_str() == "hide").count(), 1);
    assert_eq!(
        log.iter().filter(|e| e.starts_with("notification")).count(),
        1
    );
    z.0.assert_exhausted();
    r.0.assert_exhausted();
}

#[test]
fn b08_04_save_error_precedence_and_notifications_false() {
    for (region_fails, save_fails, notifications, expected) in [
        (false, true, true, Err("save")),
        (true, true, true, Err("region_write")),
        (false, false, false, Ok(())),
    ] {
        let pending = AtomicBool::new(false);
        let log = Log::default();
        let mut d = fixture();
        d.prefs.notifications = notifications;
        let data = Mutex::new(d);
        let e = effects(&pending, log.clone(), save_fails.then_some("save"));
        let (z, mut r) = adapters(&log);
        if region_fails {
            r = Region(
                FakeRegion::new(vec![
                    RegionStep::read_ok("GB"),
                    RegionStep::set_err("EE", "region_write"),
                ]),
                log.clone(),
            );
        }
        assert_eq!(invoke(&data, &pending, &z, &r, &e, NARVA_ID), expected);
        assert_eq!(data.lock().unwrap().recent, [NARVA_ID, LONDON_ID]); // original mutate-before-save behavior
        assert_eq!(e.saved.lock().unwrap().is_some(), !save_fails);
        let log = log.lock().unwrap();
        assert_eq!(log.iter().any(|s| s == "hide"), expected.is_ok());
        assert!(!log.iter().any(|s| s.starts_with("notification")));
        assert!(!pending.load(SeqCst));
        z.0.assert_exhausted();
        r.0.assert_exhausted();
    }
}

#[test]
fn b08_05_barrier_pending_excludes_second_route_and_open_then_recovers() {
    for terminal in ["success", "error", "panic-task"] {
        let pending = AtomicBool::new(false);
        let barrier = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let log = Log::default();
        let data = Mutex::new(fixture());
        let e = effects(&pending, log.clone(), None);
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                flow::begin(&pending).unwrap();
                barrier.wait();
                release.wait();
                if terminal == "panic-task" {
                    panic!("simulated blocking task panic before data lock");
                }
                if terminal == "error" {
                    return Err("write");
                }
                let (z, r) = adapters(&log);
                let out = flow::apply(&data, &z, &r, NARVA_ID.into(), |d| e.save(d));
                z.0.assert_exhausted();
                r.0.assert_exhausted();
                out
            });
            barrier.wait();
            assert_eq!(flow::begin(&pending), Err("busy"));
            assert!(!flow::can_open(&pending));
            assert!(log.lock().unwrap().is_empty());
            release.wait();
            let outcome = worker.join().unwrap_or(Err("write"));
            assert_eq!(
                flow::complete(&pending, outcome, &e),
                if terminal == "success" {
                    Ok(())
                } else {
                    Err("write")
                }
            );
        });
        if terminal != "success" {
            assert_eq!(*log.lock().unwrap(), ["menu:pending=true"]);
            assert!(e.saved.lock().unwrap().is_none());
            assert_eq!(data.lock().unwrap().recent, [LONDON_ID]);
        }
        assert!(flow::can_open(&pending));
        assert_eq!(flow::begin(&pending), Ok(()));
        pending.store(false, SeqCst);
        assert_eq!(
            log.lock()
                .unwrap()
                .iter()
                .filter(|e| e.starts_with("ZW"))
                .count(),
            usize::from(terminal == "success")
        );
    }
}

struct Settings {
    log: Log,
    fail: Option<&'static str>,
    saved: Mutex<Option<Data>>,
}
impl flow::SettingsEffects for Settings {
    fn save(&self, data: &Data) -> Result<(), &'static str> {
        record(&self.log, "save");
        if self.fail == Some("save") {
            return Err("save");
        }
        *self.saved.lock().unwrap() = Some(data.clone());
        Ok(())
    }
    fn register(&self, shortcut: &str) -> Result<(), &'static str> {
        record(&self.log, format!("register:{shortcut}"));
        if self.fail == Some("shortcut") {
            Err("shortcut")
        } else {
            Ok(())
        }
    }
    fn unregister(&self, shortcut: &str) {
        record(&self.log, format!("unregister:{shortcut}"));
    }
    fn startup(&self, on: bool) -> Result<(), &'static str> {
        record(&self.log, format!("startup:{on}"));
        if self.fail == Some("autostart") {
            Err("autostart")
        } else {
            Ok(())
        }
    }
    fn update(&self, _: &Data) {
        record(&self.log, "menu");
    }
}
#[test]
fn b08_06_favorite_and_preferences_commit_and_rollback_order() {
    let e = Settings {
        log: Log::default(),
        fail: None,
        saved: Mutex::new(None),
    };
    let data = Mutex::new(fixture());
    flow::favorite(&data, NARVA_ID.into(), &e).unwrap();
    assert!(!data.lock().unwrap().favorites.contains(&NARVA_ID.into()));
    flow::favorite(&data, NARVA_ID.into(), &e).unwrap();
    assert_eq!(
        data.lock()
            .unwrap()
            .favorites
            .iter()
            .filter(|id| id.as_str() == NARVA_ID)
            .count(),
        1
    );
    assert_eq!(*e.log.lock().unwrap(), ["save", "menu", "save", "menu"]);
    assert_eq!(
        flow::favorite(&data, "invalid".into(), &e).err(),
        Some("unknown")
    );
    assert_eq!(e.log.lock().unwrap().len(), 4);
    let fail = Settings {
        log: Log::default(),
        fail: Some("save"),
        saved: Mutex::new(None),
    };
    let before = data.lock().unwrap().favorites.clone();
    assert_eq!(
        flow::favorite(&data, NARVA_ID.into(), &fail).err(),
        Some("save")
    );
    assert_eq!(data.lock().unwrap().favorites, before);
    assert_eq!(*fail.log.lock().unwrap(), ["save"]);
    for (kind, expected) in [
        ("language", vec![]),
        ("theme", vec![]),
        ("shortcut", vec!["register:Ctrl+Alt+T"]),
        (
            "autostart",
            vec![
                "register:Ctrl+Alt+T",
                "startup:true",
                "unregister:Ctrl+Alt+T",
            ],
        ),
        (
            "save",
            vec![
                "register:Ctrl+Alt+T",
                "startup:true",
                "save",
                "startup:false",
                "unregister:Ctrl+Alt+T",
            ],
        ),
        (
            "ok",
            vec![
                "register:Ctrl+Alt+T",
                "startup:true",
                "save",
                "unregister:Alt+Shift+T",
                "menu",
            ],
        ),
    ] {
        let data = Mutex::new(fixture());
        let old = serde_json::to_value(&*data.lock().unwrap()).unwrap();
        let mut prefs = data.lock().unwrap().prefs.clone();
        prefs.shortcut = "Ctrl+Alt+T".into();
        prefs.autostart = true;
        if kind == "language" {
            prefs.language = "invalid".into();
        }
        if kind == "theme" {
            prefs.theme = "invalid".into();
        }
        let e = Settings {
            log: Log::default(),
            fail: Some(kind),
            saved: Mutex::new(None),
        };
        let result = flow::preferences(&data, prefs, &e);
        assert_eq!(*e.log.lock().unwrap(), expected, "{kind}");
        if kind == "ok" {
            assert!(result.is_ok());
            assert!(data.lock().unwrap().prefs.autostart);
        } else {
            assert_eq!(
                result.err(),
                Some(if matches!(kind, "language" | "theme") {
                    "save"
                } else {
                    kind
                })
            );
            assert_eq!(serde_json::to_value(&*data.lock().unwrap()).unwrap(), old);
            assert!(e.saved.lock().unwrap().is_none());
        }
    }
}

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".build/TZ-006-B08");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(format!("disk-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn b08_07_actual_store_writer_loader_roundtrip_and_obstructions() {
    let temp = Temp::new();
    let path = temp.0.join("preferences.json");
    let mut data = fixture();
    assert_eq!(flow::load_path(&path).recent, Vec::<String>::new());
    fs::write(&path, b"invalid json").unwrap();
    assert_eq!(flow::load_path(&path).recent, Vec::<String>::new());
    data.prefs.sync_region = false;
    data.remember(NARVA_ID.into());
    data.remember(NARVA_ID.into());
    flow::save_path(&path, &data).unwrap();
    let independent: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(independent["prefs"]["sync_region"], false);
    assert_eq!(
        independent["recent"],
        serde_json::json!([NARVA_ID, LONDON_ID])
    );
    let loaded = flow::load_path(&path);
    assert_eq!(loaded.favorites, data.favorites);
    assert_eq!(loaded.recent, data.recent);
    assert!(!loaded.prefs.sync_region);
    data.remember(HELSINKI_ID.into());
    flow::save_path(&path, &data).unwrap();
    assert_eq!(
        flow::load_path(&path).recent,
        [HELSINKI_ID, NARVA_ID, LONDON_ID]
    );
    assert!(!path.with_extension("tmp").exists());
    let obstructed = temp.0.join("obstructed.json");
    fs::create_dir(&obstructed).unwrap();
    assert_eq!(flow::save_path(&obstructed, &data), Err("save"));
    assert!(obstructed.is_dir());
    assert!(obstructed.with_extension("tmp").is_file());
    let blocked = temp.0.join("parent-file");
    fs::write(&blocked, b"owned").unwrap();
    assert_eq!(
        flow::save_path(&blocked.join("preferences.json"), &data),
        Err("save")
    );
}

#[test]
fn b08_08_sync_and_notification_matrix_preserves_preferences_and_marks() {
    for sync in [false, true] {
        for notify in [false, true] {
            for language in ["en", "ru"] {
                let pending = AtomicBool::new(false);
                let log = Log::default();
                let mut initial = fixture();
                initial.prefs.sync_region = sync;
                initial.prefs.notifications = notify;
                initial.prefs.language = language.into();
                let data = Mutex::new(initial.clone());
                let e = effects(&pending, log.clone(), None);
                let (z, mut r) = adapters(&log);
                if !sync {
                    r = Region(FakeRegion::new(vec![]), log.clone());
                }
                assert_eq!(invoke(&data, &pending, &z, &r, &e, NARVA_ID), Ok(()));
                let mut expected = vec!["ZR", "ZW:FLE Standard Time", "ZR"];
                if sync {
                    expected.extend(["RR", "RW:EE", "RR"]);
                }
                expected.extend(["save", "menu:pending=true", "hide"]);
                if notify {
                    expected.push(if language == "en" {
                        "notification:gn:590031:en"
                    } else {
                        "notification:gn:590031:ru"
                    });
                }
                assert_eq!(*log.lock().unwrap(), expected);
                assert!(flow::can_open(&pending));
                let saved = e.saved.lock().unwrap();
                let saved = saved.as_ref().unwrap();
                assert_eq!(saved.recent, [NARVA_ID, LONDON_ID]);
                assert_eq!(saved.favorites, initial.favorites);
                assert_eq!(
                    serde_json::to_value(&saved.prefs).unwrap(),
                    serde_json::to_value(&initial.prefs).unwrap()
                );
                let active = fixture_snapshot().active(&saved.recent).unwrap();
                assert_eq!(active.id, NARVA_ID);
                let rows = saved.tray_entries(Some(active));
                assert_eq!(rows.len(), 3);
                let marked: Vec<_> = rows.iter().filter(|r| r.1.contains('●')).map(|r| r.0.id).collect();
                assert_eq!(marked, [NARVA_ID]);
                z.0.assert_exhausted();
                r.0.assert_exhausted();
            }
        }
    }
}

#[test]
fn b08_09_partial_failures_precede_save_error_and_never_request_hide() {
    for fail in [None, Some("save")] {
        for (error, steps, reads) in [
            ("region_read", vec![RegionStep::read_err("region_read")], vec!["RR"]),
            ("region_unsupported", vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_err("EE", "region_unsupported"),
            ], vec!["RR", "RW:EE"]),
            ("region_mismatch", vec![
                RegionStep::read_ok("GB"),
                RegionStep::set_ok("EE"),
                RegionStep::read_ok("GB"),
            ], vec!["RR", "RW:EE", "RR"]),
        ] {
            let pending = AtomicBool::new(false);
            let log = Log::default();
            let data = Mutex::new(fixture());
            let e = effects(&pending, log.clone(), fail);
            let (z, _) = adapters(&log);
            let r = Region(FakeRegion::new(steps), log.clone());
            assert_eq!(invoke(&data, &pending, &z, &r, &e, NARVA_ID), Err(error));
            let mut expected = vec!["ZR", "ZW:FLE Standard Time", "ZR"];
            expected.extend(reads.iter().copied());
            expected.extend(["save", "menu:pending=true"]);
            assert_eq!(*log.lock().unwrap(), expected);
            assert!(flow::can_open(&pending));
            assert_eq!(data.lock().unwrap().recent, [NARVA_ID, LONDON_ID]);
            let saved = e.saved.lock().unwrap();
            assert_eq!(saved.is_some(), fail.is_none());
            if let Some(saved) = saved.as_ref() {
                assert_eq!(saved.recent, [NARVA_ID, LONDON_ID]);
                assert_eq!(saved.favorites, fixture().favorites);
            }
            z.0.assert_exhausted();
            r.0.assert_exhausted();
        }
    }
}
