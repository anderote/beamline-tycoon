import { currentGrant, equipmentStage, suggestedPart, availableExperiments, startExperiment, cancelExperiment, experimentHold } from '../game/university.js';
import { formatEnergy } from '../data/units.js';
import { fmtMoney } from './format.js';

const byId = id => document.getElementById(id);
const setText = (id, value) => {
  const el = byId(id);
  if (el.textContent !== value) el.textContent = value;
};
const shelves = ['Teaching kit', 'Optics kit', 'Applied kit', 'All equipment'];

export function grantReadout(grant) {
  if (!grant) return '';
  const reward = grant.reward;
  const prize = [reward.data && '+' + reward.data + ' data',
    reward.funding && '+' + fmtMoney(reward.funding),
    reward.reputation && '+' + reward.reputation + ' rep'].filter(Boolean).join('  ');
  return grant.name + '  ·  ' + grant.goal + '  →  ' + prize;
}

export class LabConsole {
  constructor(game, input, ui, designer, designPlacer) {
    this.game = game;
    this.input = input;
    this.ui = ui;
    this.designer = designer;
    this.designPlacer = designPlacer;
    this.views = [...document.querySelectorAll('[data-lab-view]')];
    for (const btn of this.views) btn.onclick = () => this.show(btn.dataset.labView);
    byId('lab-designer').onclick = () => {
      const line = this.line();
      if (line?.sourceId) designer.openFromSource(line.sourceId);
      else designer.openDesign(null);
    };
    byId('lab-lines').onchange = e => {
      game.selectedBeamlineId = e.target.value;
      game.emit('beamlineSelected', e.target.value);
      this.render();
    };
    byId('lab-toggle').onclick = () => {
      const line = this.line();
      if (line) game.toggleBeam(line.id);
      this.render();
    };
    byId('lab-shelf').onclick = () => {
      this.all = !this.all;
      this.refreshShelf();
      this.render();
    };
    byId('lab-inspect').onclick = () => {
      const line = this.line();
      if (line) this.ui.openBeamlineWindow(line.id);
    };
    byId('lab-contract').onchange = () => this.render();
    byId('lab-start').onclick = () => {
      if (this.game.state.activeExperiment) cancelExperiment(this.game);
      else startExperiment(this.game, byId('lab-contract').value, this.line()?.sourceId);
      this.render();
    };
    game.on(event => {
      if (event === 'beamlineSelected') this.render();
      if (event === 'researchChanged' && this.guided() && !designer.isOpen) this.refreshShelf();
    });
  }

  guided() {
    return this.game.state.scenarioRules?.career === 'university' && !this.all
      && !this.game.getActiveBeamlineTypeId();
  }

  showPart(key, comp) {
    return !this.guided() || suggestedPart(this.game.state, key, comp);
  }

  refreshShelf() {
    const category = document.querySelector('#category-tabs .cat-tab.active')?.dataset.category;
    if (category && this.ui.activeMode === 'beamline') this.ui.updatePalette(category);
  }

  line() {
    const lines = this.game.registry.getAll();
    return lines.find(entry => entry.id === this.game.selectedBeamlineId) || lines[0];
  }

  show(view) {
    if (!this.game.state.scenarioRules?.career || this.designer.isOpen) return;
    if (view !== 'build') {
      if (this.designPlacer.active) this.designPlacer.cancel();
      if (this.ui.activeMode !== 'beamline') {
        byId('mode-switcher').querySelector('[data-mode="beamline"]').click();
      }
      this.input.leaveBuildView();
    }
    this.view = view;
    this.render();
  }

  renderExperiments(entry) {
    const s = this.game.state;
    const offers = availableExperiments(s);
    const show = offers.length > 0 && this.view === 'analyze';
    byId('lab-experiments').hidden = !show;
    document.body.classList.toggle('lab-running-study', show);
    if (!show) return;
    const run = s.activeExperiment;
    const select = byId('lab-contract');
    if (offers.length !== select.options.length || offers.some((e, i) => select.options[i].value !== e.id)) {
      select.replaceChildren(...offers.map(e => new Option(e.name, e.id)));
    }
    if (run) select.value = run.id;
    select.disabled = !!run;
    const exp = offers.find(e => e.id === select.value) || offers[0];
    const line = run ? this.game.registry.getBySourceId(run.sourceId) : entry;
    const hold = experimentHold(exp, line);
    const progress = run ? run.elapsed + '/' + exp.seconds + 's' : exp.seconds + 's continuous';
    byId('lab-start').disabled = !run && !entry?.sourceId;
    setText('lab-start', run ? 'Cancel run' : hold && entry ? 'Queue run' : 'Start run');
    setText('lab-requirement', grantReadout({ ...exp, name: [line?.name, progress, hold].filter(Boolean).join(' · ') }));
  }

  render() {
    const s = this.game.state;
    const kind = s.scenarioRules?.career;
    if (this.session !== kind) {
      this.session = kind;
      this.view = kind === 'university' ? 'operate' : 'build';
      this.all = false;
    }
    if (!kind) {
      document.body.classList.remove('lab-running-study');
      if (document.body.dataset.labView) delete document.body.dataset.labView;
      return;
    }
    const view = this.view;
    if (document.body.dataset.labView !== view) document.body.dataset.labView = view;
    for (const button of this.views) {
      const active = String(view === button.dataset.labView);
      if (button.getAttribute('aria-pressed') !== active) button.setAttribute('aria-pressed', active);
    }
    const stage = equipmentStage(s);
    byId('lab-shelf').hidden = kind !== 'university' || stage === 3 || !!this.game.getActiveBeamlineTypeId() || this.ui.activeMode !== 'beamline';
    setText('lab-shelf', this.all ? 'Show ' + shelves[stage] : 'All equipment');
    setText('lab-kit', this.guided() && this.ui.activeMode === 'beamline' ? shelves[stage] : '');
    const lines = this.game.registry.getAll();
    const entry = this.line();
    const select = byId('lab-lines');
    if (lines.length !== select.options.length || lines.some((e, i) =>
      e.name !== select.options[i].text || e.id !== select.options[i].value)) {
      select.replaceChildren(...lines.map(e => new Option(e.name, e.id)));
    }
    select.hidden = lines.length < 2;
    if (entry && select.value !== entry.id) select.value = entry.id;
    this.renderExperiments(entry);
    const beam = entry?.beamState;
    const running = entry?.status === 'running';
    const ready = beam?.canRun;
    byId('lab-toggle').disabled = !entry || (!running && !ready);
    byId('lab-inspect').disabled = !entry;
    setText('lab-toggle', running ? 'Stop beam' : ready ? 'Start beam' : 'Standby');
    const status = !entry ? 'No line' : running && ready ? 'Running' : ready ? 'Ready' : 'Waiting';
    const energy = formatEnergy(beam?.beamEnergy);
    const values = view === 'analyze' && beam
      ? [energy.val + ' ' + energy.unit, (beam.beamCurrent || 0).toPrecision(3) + ' mA', (beam.effectiveDataRate || 0).toFixed(3) + ' raw data/s',
        ((beam.totalLossFraction || 0) * 100).toFixed(1) + '% loss', fmtMoney(beam.serviceRevenue || 0) + '/s service'] : [];
    const signal = [status, ...values].join('   ');
    setText('lab-signal', signal);
    if (byId('lab-signal').title !== signal) byId('lab-signal').title = signal;
    const grant = grantReadout(currentGrant(s, lines));
    const study = s.activeExperiment;
    const invitation = study ? '   /   Experiment · ' + study.elapsed + 's uninterrupted'
      : availableExperiments(s).length ? '   /   Experiments in Analyze' : '';
    const arriving = kind === 'university' && !s.completedObjectives.includes('campusSample')
      && !ready && !running && (s.tick === 0 || s.staffMembers.some(m => m.profession === 'operator' && m.job?.phase === 'travel'));
    const hint = !entry ? 'Build a beamline or load a design.' :
      arriving ? 'Your operator is heading to the console. Select Start beam when ready.' :
      (!ready && beam.holdReason) || (view === 'analyze'
        ? 'Data path · ' + (s.dataSystemSnapshot?.bottleneck || 'Awaiting measurement')
          + '    /    Lab processed ' + (s.dataSystemSnapshot?.processed || 0).toFixed(3) + ' data/s'
        : (grant || 'Use 1–6 for construction.') + invitation);
    setText('lab-goal', hint);
    if (byId('lab-goal').title !== hint) byId('lab-goal').title = hint;
  }
}
