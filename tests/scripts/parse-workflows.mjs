import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';

const paths = process.argv.slice(2);
if (paths.length === 0) paths.push('.github/workflows/ci.yaml', '.github/workflows/cd.yaml');
const workflows = paths.map(path => {
  const document = parseDocument(fs.readFileSync(path, 'utf8'), { uniqueKeys: true, version: '1.2' });
  if (document.errors.length) throw new Error(`${path}: ${document.errors.map(e => e.message).join('; ')}`);
  const value = document.toJS();
  if (!value || typeof value !== 'object' || !value.on || !value.jobs) throw new Error(`${path}: missing workflow structure`);
  return value;
});
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const baselineDigest = '6023ea10c9fd8e69f6f5832b85e2eb8c1637e7a6907dc2175c2c4742b51ae771';
const cdDigest = '0ee8e423d4a32515ae9ccd6d934f130ccb0a8590aa076d3e9a6873ea359762b4';
const resolverRun = '. ./scripts/version.ps1\n$version = Get-ReleaseVersion\n"version=$version" >> $env:GITHUB_OUTPUT\n"VERSION=$version" >> $env:GITHUB_ENV\n';
const historicalLine = '$version = Get-ReleaseVersion -RunNumber $env:GITHUB_RUN_NUMBER';
const gates = [
  { name: 'Check test TypeScript contracts', id: 'test-types', run: './node_modules/.bin/vue-tsc.cmd --noEmit -p tsconfig.test.json' },
  { name: 'Run complete nonempty Vue unit suite', id: 'vue-tests', run: 'npm.cmd run test:unit' },
  { name: 'Prepare locked GNU dependencies before offline tests', id: 'test-dependencies', env: { RUSTUP_TOOLCHAIN: 'stable-x86_64-pc-windows-gnu' }, run: "cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu\nif ($LASTEXITCODE) { throw 'Locked Rust dependency preparation failed' }\n" },
  { name: 'Run complete nonempty Rust regression suite', id: 'rust-tests', env: { RUSTUP_TOOLCHAIN: 'stable-x86_64-pc-windows-gnu', CARGO_NET_OFFLINE: 'true' }, run: './tests/scripts/run-rust-tests.ps1' },
  { name: 'Run script and workflow contracts using verified tool cache', id: 'contracts', run: './tests/scripts/run-contracts.ps1' },
];
const requireContract = (condition, reason) => { if (!condition) throw new Error(reason); };
const equal = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

function validateResolver(ci) {
  const found = ci.jobs.build.steps.filter(step => step.id === 'version');
  requireContract(found.length === 1, 'resolver: unique version step');
  const step = found[0];
  requireContract(equal(Object.keys(step).sort(), ['id', 'name', 'run']) &&
    step.name === 'Resolve release version' && step.run === resolverRun, 'resolver: exact keys and content');
}

function validateGates(ci) {
  const steps = ci.jobs.build.steps;
  const commandIndex = command => {
    const matches = steps.map((step, index) => step.run === command ? index : -1).filter(index => index >= 0);
    requireContract(matches.length === 1, `gates: unique anchor ${command}`);
    return matches[0];
  };
  const indices = gates.map(expected => {
    const found = steps.filter(step => step.id === expected.id);
    requireContract(found.length === 1, `gates: unique ${expected.id}`);
    requireContract(equal(found[0], expected), `gates: exact ${expected.id}`);
    return steps.indexOf(found[0]);
  });
  const typecheck = commandIndex('npm.cmd run typecheck');
  const build = commandIndex('./scripts/build.ps1 -Version $env:VERSION');
  const packaging = commandIndex('./scripts/build-installer.ps1 -Version $env:VERSION');
  const smoke = commandIndex('./scripts/smoke.ps1 -Version $env:VERSION');
  const hashes = steps.map((step, index) => step.id === 'hashes' ? index : -1).filter(index => index >= 0);
  requireContract(hashes.length === 1, 'gates: unique hashes anchor');
  requireContract(typecheck < indices[0] && indices[0] < indices[1] && indices[1] < indices[2] && indices[2] < build &&
    build < indices[3] && indices[3] < packaging && packaging < smoke && smoke < indices[4] && indices[4] < hashes[0], 'gates: reviewed order');
}

function validatePins(graphs) {
  for (const workflow of graphs) {
    for (const job of Object.values(workflow.jobs)) {
      for (const owner of [job, ...(job.steps ?? [])]) {
        if (owner.uses && !owner.uses.startsWith('./')) {
          requireContract(/^[^@]+@[0-9a-f]{40}$/.test(owner.uses), 'pins: external action requires 40-hex SHA');
        }
      }
    }
  }
}

function validateGraph(ci, cd) {
  const steps = ci.jobs.build.steps;
  const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  requireContract(checkouts.length === 1 && checkouts[0].with?.ref === '${{ github.sha }}' &&
    checkouts[0].with['persist-credentials'] === false, 'graph: pushed checkout SHA');
  const installs = steps.filter(step => step.run === 'npm.cmd ci');
  requireContract(installs.length === 1 && steps.findIndex(step => step.id === 'version') < steps.indexOf(installs[0]), 'graph: resolver before npm ci');
  const outputs = { version: '${{ steps.version.outputs.version }}', artifact: '${{ steps.upload.outputs.artifact-id }}', portable: '${{ steps.hashes.outputs.portable }}', setup: '${{ steps.hashes.outputs.setup }}' };
  requireContract(equal(ci.jobs.build.outputs, outputs), 'graph: build outputs');
  for (const name of Object.keys(outputs)) {
    requireContract(ci.on.workflow_call.outputs[name]?.value === `\${{ jobs.build.outputs.${name} }}`, `graph: reusable ${name} output`);
  }
  const uploads = steps.filter(step => step.id === 'upload');
  requireContract(uploads.length === 1 && uploads[0].if === "github.event_name == 'push'" &&
    steps.findIndex(step => step.id === 'contracts') < steps.indexOf(uploads[0]) &&
    uploads[0].with.path === 'dist-native/${{ steps.version.outputs.version }}/TimezoneSwitch.exe\ndist-native/${{ steps.version.outputs.version }}/TimezoneSwitch-${{ steps.version.outputs.version }}-Setup.exe\n', 'graph: verified upload paths');
  requireContract(cd.jobs.build.uses === './.github/workflows/ci.yaml' && cd.jobs.release.needs === 'build', 'graph: reusable CD build');
  const publish = cd.jobs.release.steps.filter(step => step.name === 'Publish once for this push');
  requireContract(publish.length === 1 && publish[0].env.VERSION === '${{ needs.build.outputs.version }}' &&
    publish[0].env.PORTABLE_HASH === '${{ needs.build.outputs.portable }}' &&
    publish[0].env.SETUP_HASH === '${{ needs.build.outputs.setup }}', 'graph: CD version and hashes');
  requireContract(cd.jobs.release.steps[0].with['artifact-ids'] === '${{ needs.build.outputs.artifact }}', 'graph: CD artifact ID');
}

function validateContracts(graphs) {
  const [ci, cd] = graphs;
  // Validate raw objects before constructing the one permitted historical projection.
  validateResolver(ci);
  validateGates(ci);
  validatePins(graphs);
  validateGraph(ci, cd);
  const projection = structuredClone(ci);
  const version = projection.jobs.build.steps.find(step => step.id === 'version');
  const lines = version.run.split('\n');
  lines[1] = historicalLine;
  version.run = lines.join('\n');
  const addedIds = new Set(gates.map(gate => gate.id));
  projection.jobs.build.steps = projection.jobs.build.steps.filter(step => !addedIds.has(step.id));
  const baselineProjection = digest(projection);
  requireContract(baselineProjection === baselineDigest, 'baseline: unexpected CI graph drift');
  requireContract(digest(cd) === cdDigest, 'cd: unexpected release graph drift');
  return baselineProjection;
}

const originalJson = JSON.stringify(workflows);
const baselineProjection = validateContracts(workflows);
const controls = [];
function rejectMutation(name, reason, mutate) {
  const copy = structuredClone(workflows);
  mutate(copy);
  let actualReason;
  try { validateContracts(copy); } catch (error) { actualReason = error.message; }
  requireContract(actualReason === reason, `control ${name}: expected ${reason}; actual ${actualReason ?? 'accepted'}`);
  requireContract(JSON.stringify(workflows) === originalJson, `control ${name}: original workflows mutated`);
  controls.push({ name, reason: actualReason, originalsUnchanged: true });
}
const versionStep = graphs => graphs[0].jobs.build.steps.find(step => step.id === 'version');
rejectMutation('old-run-argument', 'resolver: exact keys and content', graphs => {
  versionStep(graphs).run = resolverRun.replace('$version = Get-ReleaseVersion\n', `${historicalLine}\n`);
});
rejectMutation('patch-arithmetic', 'resolver: exact keys and content', graphs => {
  versionStep(graphs).run += '$version = ([version]$version).Build + 1\n';
});
rejectMutation('drop-export', 'resolver: exact keys and content', graphs => {
  versionStep(graphs).run = resolverRun.replace('"VERSION=$version" >> $env:GITHUB_ENV\n', '');
});
rejectMutation('duplicate-version', 'resolver: unique version step', graphs => {
  graphs[0].jobs.build.steps.push(structuredClone(versionStep(graphs)));
});
rejectMutation('conditional-version', 'resolver: exact keys and content', graphs => {
  versionStep(graphs).if = "github.event_name == 'push'";
});
rejectMutation('checkout-ref', 'graph: pushed checkout SHA', graphs => {
  graphs[0].jobs.build.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref = 'master';
});
rejectMutation('late-version', 'graph: resolver before npm ci', graphs => {
  const steps = graphs[0].jobs.build.steps;
  const [step] = steps.splice(steps.findIndex(item => item.id === 'version'), 1);
  steps.splice(steps.findIndex(item => item.run === 'npm.cmd ci') + 1, 0, step);
});
rejectMutation('duplicate-gate', 'gates: unique vue-tests', graphs => {
  graphs[0].jobs.build.steps.push(structuredClone(graphs[0].jobs.build.steps.find(step => step.id === 'vue-tests')));
});
rejectMutation('weaken-gate', 'gates: exact test-dependencies', graphs => {
  graphs[0].jobs.build.steps.find(step => step.id === 'test-dependencies').run = gates[2].run.split('\n')[0] + '\n';
});
rejectMutation('unpin-action', 'pins: external action requires 40-hex SHA', graphs => {
  graphs[0].jobs.build.steps.find(step => step.uses?.startsWith('actions/checkout@')).uses = 'actions/checkout@v7';
});
rejectMutation('cd-tag-verification', 'cd: unexpected release graph drift', graphs => {
  const step = graphs[1].jobs.release.steps.find(step => step.name === 'Publish once for this push');
  const old = 'target["type"] != "commit" or target["sha"] != sha';
  requireContract(step.run.includes(old), 'control cd-tag-verification: mutation site missing');
  step.run = step.run.replace(old, 'target["type"] != "commit"');
});
requireContract(JSON.stringify(workflows) === originalJson, 'Original workflow graphs mutated');
process.stdout.write(JSON.stringify({ workflows, baselineProjection, digests: workflows.map(digest), parser: 'yaml@2.8.2', controls }));
