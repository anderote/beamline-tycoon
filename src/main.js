// src/main.js — Beamline Tycoon entry point

import './three-global.js';
import { BeamlineRegistry } from './beamline/BeamlineRegistry.js';
import { BeamPhysics } from './beamline/physics.js';
import { createDeferredPhysicsStart } from './beamline/deferred-physics-start.js';
import { PARAM_DEFS } from './beamline/component-physics.js';
import { Game } from './game/Game.js';
import { launchScenario } from './game/scenario-launch.js';
import { SpriteManager } from './renderer/sprites.js';
// designer-renderer attaches methods to BeamlineDesigner.prototype.
import './renderer/designer-renderer.js';
// ThreeRenderer transitively loads UIHost + hud.js + overlays.js, which
// attach DOM-side UI methods to UIHost.prototype.
import { ThreeRenderer } from './renderer3d/ThreeRenderer.js';
import { YAW_STEP } from './renderer3d/free-orbit-math.js';
import { InputHandler } from './input/InputHandler.js';
import { LabConsole } from './ui/LabConsole.js';
import { BeamlineDesigner } from './ui/BeamlineDesigner.js';
import { GuidedBeamlineSetup } from './ui/GuidedBeamlineSetup.js';
import { UtilityPlantGuide } from './ui/UtilityPlantGuide.js';
import { DesignLibrary } from './ui/DesignLibrary.js';
import { DesignPlacer } from './ui/DesignPlacer.js';
import { ProbeWindow } from './ui/probe.js';
import { ViewRouter } from './ui/ViewRouter.js';
import { MODES } from './data/modes.js';
import { COMPONENTS } from './data/components.js';
import {
  PENDING_SCENARIO_KEY,
  loadCustomScenario,
  loadCustomScenarioById,
  migrateLegacyCustomScenario,
  resolveScenario,
} from './data/scenarios.js';
import { MusicPlayer } from './ui/MusicPlayer.js';
import { TitleScreen } from './ui/TitleScreen.js';
import { WelcomeDialog } from './ui/WelcomeDialog.js';
import { lazyDialog } from './ui/lazy-dialog.js';
import { CloudSaves } from './game/CloudSaves.js';
import { openUtilityInspectorForLine } from './ui/utility-inspector-command.js';
import { UtilityStatsPanel } from './ui/UtilityStatsPanel.js';
import { EconomyWindow } from './ui/EconomyWindow.js';
import { ControlRoomWindow } from './ui/ControlRoomWindow.js';
import { BeamlinesMenu } from './ui/BeamlinesMenu.js';
import {
  SKIP_TITLE_SESSION_KEY,
  returnToMainMenu,
} from './ui/main-menu-navigation.js';
import { ScenarioPicker } from './ui/ScenarioPicker.js';
import { startTitleScenario } from './ui/title-scenario-start.js';
import { wireUtility } from './data/scenarios/scenario-wiring.js';
import { EffectsWorkshop } from './ui/EffectsWorkshop.js';

// Some code may still reference these as globals (Pyodide bridge, etc.)
// Expose them on window during transition
window.COMPONENTS = COMPONENTS;
window.PARAM_DEFS = PARAM_DEFS;

// Clear old saves from the grid-based version
const oldSave = localStorage.getItem('beamlineCowboy');
if (oldSave) localStorage.removeItem('beamlineCowboy');

// Upgrade the retired single Scenario Admin slot before any title, editor, or
// New Game path reads local scenarios. The migration keeps the legacy payload
// until the new catalogue entry has been written and verified.
try { migrateLegacyCustomScenario(); }
catch (error) { console.warn('[scenario] Legacy scenario migration deferred:', error); }

(async function main() {
  // Capture save existence BEFORE game.load()/start() can autosave.
  const hadSave = !!localStorage.getItem('beamlineTycoon');

  // Title screen — skipped on demo mode, after in-menu "New Game" /
  // scenario-picker reloads (skipTitle flag), or with a pending scenario.
  const bootParams = new URLSearchParams(location.search);
  // Dev-only Scenario Editor mode (?editor=1 resumes the current project;
  // ?editor=new starts from a blank world without deleting the saved project).
  // Compile-time gated: in production builds import.meta.env.DEV is false,
  // so IS_EDITOR is always false and the dynamic import of ScenarioEditor
  // below is dead-code-eliminated from the bundle.
  const IS_EDITOR = import.meta.env.DEV && bootParams.has('editor');
  const skipTitleFlag = !!sessionStorage.getItem(SKIP_TITLE_SESSION_KEY);
  if (skipTitleFlag) sessionStorage.removeItem(SKIP_TITLE_SESSION_KEY);
  const skipTitle = skipTitleFlag
    || IS_EDITOR
    || bootParams.has('demo') || location.hash.includes('demo')
    || !!localStorage.getItem(PENDING_SCENARIO_KEY);
  const titleScreen = skipTitle ? null : new TitleScreen();

  // Music player boots first: its manifest fetch is tiny, so the soundtrack
  // becomes playable (via the title screen's click-anywhere gesture) long
  // before the heavy renderer/sprite/physics loading finishes.
  const musicPlayer = new MusicPlayer();

  const registry = new BeamlineRegistry();
  const game = new Game(registry);

  // Cloud-save detection (Deep Tech Week deployment). Non-blocking — local
  // dev has no API and stays in local mode. The Save/Load dialog reads
  // game.cloud each time it opens, so a late-arriving result still applies.
  game.cloud = { checked: false, available: false };
  CloudSaves.detect().then((r) => { game.cloud = { checked: true, ...r }; });
  const router = new ViewRouter();
  game.viewRouter = router;
  const spriteManager = new SpriteManager();
  const spriteIndexesReady = spriteManager.loadIndexes();

  const renderer = new ThreeRenderer(game, spriteManager);
  let titleSessionActive = !!titleScreen;
  const scenarioPicker = new ScenarioPicker(game, {
    startInPlace: (scenario) => {
      if (!titleSessionActive) return false;
      const started = startTitleScenario({
        game, scenario, renderer, input, router, probeWindow, guidedSetup,
        utilityPlantGuide, titleScreen, maybeShowWelcome,
      });
      if (started) titleSessionActive = false;
      return started;
    },
    beforeReload: () => {
      game.stop();
      renderer.prepareForReload();
    },
  });
  // Keep every boot from submitting frames while load/scenario wiring is
  // still replacing the world. Title boots retain the gate through Continue;
  // skip-title boots release it once all startup composition is complete.
  renderer.setRenderingSuspended(true);
  window._renderer = renderer;
  window.game = game;
  window.dev = {
    enable() { game.setDevMode(true); },
    disable() { game.setDevMode(false); },
    toggle() { game.setDevMode(!game.devMode); },
    get on() { return game.devMode; },
    explode(position, options) { return renderer.explodeWorld(position, options); },
    undoPhysics() { return renderer.undoLastPhysicsIncident(); },
    physicsStats() { return renderer.getPhysicsStats(); },
    lightingStats() { return renderer.getLightingStats(); },
  };
  if (game.devMode) {
    // Apply the unlimited-funding boost immediately so the HUD reflects it
    // before the first tick. setDevMode also emits resourcesChanged.
    game.setDevMode(true);
  }
  titleScreen?.setLoadingStatus('Starting 3D...');
  await renderer.init();

  titleScreen?.setLoadingStatus('Indexing UI...');
  await spriteIndexesReady;

  const input = new InputHandler(renderer, game);
  renderer._inputHandler = input;
  renderer.effectsWorkshop = new EffectsWorkshop(renderer, input);
  const designer = new BeamlineDesigner(game, renderer);
  game._designer = designer;
  const beamlinesMenu = new BeamlinesMenu(game, {
    onOpenInfo: beamlineId => renderer.ui.openBeamlineWindow(beamlineId),
  });
  const guidedSetup = new GuidedBeamlineSetup(game, renderer, input);
  game._guidedSetup = guidedSetup;
  const utilityPlantGuide = new UtilityPlantGuide(game);
  game._utilityPlantGuide = utilityPlantGuide;
  const designLibrary = new DesignLibrary(game, designer, renderer);
  const designPlacer = new DesignPlacer(game, renderer);
  game._designPlacer = designPlacer;
  renderer.ui.labConsole = new LabConsole(game, input, renderer.ui, designer, designPlacer);

  // The one way a design becomes a placement ghost. Three surfaces reach it —
  // the design library's "Place" button, its Stock tab, and the blueprint
  // gallery in the New Beamline picker — and they must behave identically, so
  // the sequencing lives here rather than three times over.
  const startDesignPlacement = (design) => {
    if (!design) return;
    if (designer.isOpen) {
      designer._suppressHashUpdate = true;
      designer.close();
    }
    if (window.location.hash !== '#game') window.location.hash = 'game';

    // ORDER IS LOAD BEARING. A stock blueprint carries the beamline type it IS,
    // and its first component is a source — so DesignPlacer.confirm()'s first
    // placeJunction is what mints the registry entry, and
    // Game._ensureBeamlineForSourcePlaceable stamps it from
    // pendingBeamlineTypeId at that instant. Arming here, before the ghost even
    // exists, puts the pick strictly ahead of any click that could place
    // anything; arming it inside the placer would put the same rule in a second
    // place. A player-saved design has no typeId and arms nothing, exactly as
    // before.
    if (design.typeId) game.startNewBeamline(design.typeId);

    renderer.ui.labConsole.show('build');
    designPlacer.start(design);
    game.log('Click to place design. F=rotate, R=reflect, Esc=cancel', 'info');
  };
  game._startDesignPlacement = startDesignPlacement;
  designLibrary.onPlace = startDesignPlacement;

  // Palette item clicks route straight from hud.js into
  // InputHandler.selectPaletteTool via each item's {kind, key} dataset —
  // no per-family renderer callback slots anymore.
  renderer._onPaletteClick = (idx) => input._syncPaletteClick(idx);
  renderer._onTabSelect = (category) => { input.selectedCategory = category; input.paletteIndex = -1; input._hidePreview(); };

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (MODES[mode]?.disabled) return;
      input.setActiveMode(mode);
    });
  });

  const probeWindow = new ProbeWindow(game);
  renderer.onProbeClick = (node) => probeWindow.addPin(node);

  // Host-layer save sections (camera/UI mode, probe pins, designer session).
  // Registered before game.load() so their sections restore on boot; the
  // load callbacks only stash — the actual restore runs after load returns
  // (and after any pending scenario is applied) in the blocks below.
  let restoredView = null;
  let restoredProbe = null;
  game.registerSerializer('probe', {
    save: () => probeWindow.toJSON(),
    load: (data) => { restoredProbe = data; },
  });
  game.registerSerializer('view', {
    save: () => ({
      zoom: renderer.zoom,
      worldX: renderer.world.x,
      worldY: renderer.world.y,
      panX: renderer._panX,
      panY: renderer._panY,
      viewRotationIndex: renderer._isoYawIdx,
      activeMode: input.activeMode,
      selectedCategory: input.selectedCategory,
      route: window.location.hash.slice(1) || 'game',
    }),
    load: (data) => { restoredView = data; },
  });
  game.registerSerializer('designer', {
    save: () => designer.serializeState(),
    // designerState's runtime home stays on game.state (BeamlineDesigner and
    // InputHandler read it directly); only its persistence moved to aux.
    load: (data) => { game.state.designerState = data || null; },
  });
  game.registerSerializer('guidedSetup', {
    save: () => guidedSetup.toJSON(),
    load: (data) => guidedSetup.fromJSON(data),
  });
  game.registerSerializer('utilityPlantGuide', {
    save: () => utilityPlantGuide.toJSON(),
    load: (data) => utilityPlantGuide.fromJSON(data),
  });

  game.on((event) => {
    if (event === 'beamlineChanged') {
      renderer._renderProbeFlags(probeWindow.pins);
    }
  });

  // Scenario Editor (dev-only): fresh blank world — skip loading the
  // player's save AND suppress autosave, so their real game survives the
  // editor session untouched. Exit reloads without ?editor=1 and the
  // normal boot path picks the save right back up.
  if (IS_EDITOR) {
    const { ScenarioEditor } = await import('./ui/ScenarioEditor.js');
    const editorTarget = bootParams.get('editor');
    const requestedFreshProject = editorTarget === 'new';
    const builtInScenarioId = editorTarget?.startsWith('builtin:')
      ? decodeURIComponent(editorTarget.slice('builtin:'.length))
      : null;
    // A local id reopens exactly that playable scenario. `editor=1` keeps old
    // bookmarks working by opening the newest migrated single-slot project.
    const localScenario = requestedFreshProject || builtInScenarioId
      ? null
      : editorTarget === '1'
        ? loadCustomScenario()
        : loadCustomScenarioById(editorTarget);
    const builtInScenario = builtInScenarioId ? resolveScenario(builtInScenarioId) : null;
    const existingScenario = localScenario || (builtInScenario && {
      id: builtInScenario.id,
      name: builtInScenario.name,
      // Marks this stock baseline as saveable under the same local id. Its
      // actual map is applied below, including dynamic setup content.
      data: {},
    });
    const freshEditorProject = requestedFreshProject || !existingScenario;
    if (localScenario?.data) game.applyScenario(localScenario.data);
    else if (builtInScenario?.generator) {
      game.applyScenario(builtInScenario.generator());
      builtInScenario.setup?.(game);
    }
    const scenarioEditor = new ScenarioEditor(game, existingScenario, {
      fresh: freshEditorProject,
    });
    scenarioEditor.init();
    window.scenarioEditor = scenarioEditor;
  } else {
    titleScreen?.setLoadingStatus('Restoring facility...');
    game.load();

    // Apply pending scenario (set by scenario picker or the editor's
    // "Play This Scenario" before reload). resolveScenario also checks the
    // beamlineTycoon.customScenario slot for editor-exported scenarios.
    const pendingScenario = localStorage.getItem(PENDING_SCENARIO_KEY);
    if (pendingScenario) {
      localStorage.removeItem(PENDING_SCENARIO_KEY);
      const scenario = resolveScenario(pendingScenario);
      if (launchScenario(game, scenario)) {
        if (scenario.openingView) {
          restoredView = null;
          renderer.resetViewForNewSession(scenario.openingView);
        }
        game.save();
        game.log(`Scenario "${scenario.name}" loaded.`, 'good');
      }
    }
  }

  if (restoredView) {
    renderer.zoom = restoredView.zoom;
    if (typeof restoredView.panX === 'number') {
      renderer._panX = restoredView.panX;
      renderer._panY = restoredView.panY;
      renderer._isoYawIdx = restoredView.viewRotationIndex || 0;
      renderer._viewRotationAngle = renderer._isoYawIdx * YAW_STEP;
    } else {
      // Legacy save: derive pan from the old world.x/y offset (rotation=0 math).
      const screenW = renderer.app.screen.width;
      const screenH = renderer.app.screen.height;
      const centerIsoX = (screenW / 2 - restoredView.worldX) / renderer.zoom;
      const centerIsoY = (screenH / 2 - restoredView.worldY) / renderer.zoom;
      const col = (centerIsoX / 32 + centerIsoY / 16) / 2;
      const row = (centerIsoY / 16 - centerIsoX / 32) / 2;
      renderer._panX = col * 2;
      renderer._panY = row * 2;
    }
    renderer._syncOverlayFromPan();
    renderer._updateCameraLookAt();
    renderer.ui.syncCameraSettings();
    // Restore active mode and selected category/tab
    if (restoredView.activeMode && MODES[restoredView.activeMode]) {
      // For facility mode, restore the Labs/Rooms group toggle before regenerating tabs
      if (restoredView.activeMode === 'facility' && restoredView.selectedCategory) {
        const restoredCat = MODES.facility.categories[restoredView.selectedCategory];
        if (restoredCat?.group) renderer._facilityGroup = restoredCat.group;
      }
      input.setActiveMode(restoredView.activeMode);
      // setActiveMode does not rebuild the tab bar, so without this the bar
      // still shows the mode init() built and the restored tab is missing.
      renderer._generateCategoryTabs?.();
      if (restoredView.selectedCategory) {
        input.selectedCategory = restoredView.selectedCategory;
        renderer.updatePalette(restoredView.selectedCategory, {
          freshTab: restoredView.activeMode === 'infra',
        });
        document.querySelectorAll('.cat-tab').forEach(t => {
          t.classList.toggle('active', t.dataset.category === restoredView.selectedCategory);
        });
      }
    }
  }

  titleScreen?.setLoadingStatus('Finalizing...');

  // game.load()/scenario launch can replace nearly the entire scene after the
  // renderer's initial build. Rebuild that final world once, after restoring
  // the saved camera so startup LOD is correct. Native WebGPU submits exactly
  // one ordinary post-processed frame behind the opaque title after that peak
  // allocation phase; it does not bulk-compile a second camera-motion pipeline
  // family during startup.
  renderer.refresh();
  // On a fresh title there is no Continue world. Compiling the discarded
  // blank map also races New Game when it replaces the scene during a draw.
  const warmBootWorld = !titleScreen || hadSave;
  if (warmBootWorld && renderer.usesNativeWebGPU()) {
    renderer.finishLodPreparations();
    renderer.renderPreparedWorldFrame();
  }

  if (restoredProbe) {
    probeWindow.fromJSON(restoredProbe);
  }

  // Restore designer state if it was open
  if (game.state.designerState && game.state.designerState.isOpen) {
    designer.restoreState(game.state.designerState);
  }

  // View routing
  router.on((view, params) => {
    if (view === 'designer') {
      if (designLibrary.isOpen) {
        designLibrary._suppressHashUpdate = true;
        designLibrary.close();
      }
      if (params.edit) {
        const blId = parseInt(params.edit, 10);
        const entry = game.registry.get(`bl-${blId}`);
        if (entry && entry.sourceId && (!designer.isOpen || designer.editSourceId !== entry.sourceId)) {
          designer.openFromSource(entry.sourceId);
        }
      } else if (params.design) {
        const designId = parseInt(params.design, 10);
        const design = game.getDesign(designId);
        if (design && (!designer.isOpen || designer.designId !== designId)) {
          designer.openDesign(design);
        }
      } else {
        if (!designer.isOpen) designer.openDesign(null);
      }
    } else if (view === 'designs') {
      if (designer.isOpen) {
        designer._suppressHashUpdate = true;
        designer.close();
      }
      if (!designLibrary.isOpen) designLibrary.open();
    } else {
      // #game or default
      if (designer.isOpen) {
        designer._suppressHashUpdate = true;
        designer.close();
      }
      if (designLibrary.isOpen) {
        designLibrary._suppressHashUpdate = true;
        designLibrary.close();
      }
    }
  });

  // Facility operations console — a display-only view over published beam,
  // staffing, utility-fault, and economy snapshots.
  document.getElementById('btn-control-room').addEventListener('click', () => {
    ControlRoomWindow.toggle(game);
  });

  // Economy button — toggles the cash-flow window (same gesture as the K key)
  document.getElementById('btn-economy').addEventListener('click', () => {
    EconomyWindow.toggle(game);
  });

  // Facility utility overview. Discovery owns network membership, so the
  // window can list every disconnected topology separately and route a row to
  // the exact same inspector used by a direct world-line click.
  document.getElementById('btn-utilities').addEventListener('click', () => {
    UtilityStatsPanel.toggle(game);
  });

  // Load Design button inside the designer — opens library as a modal on top
  document.getElementById('dsgn-load-design').addEventListener('click', () => {
    designLibrary.open(true);
  });

  // Welcome/guide dialog — auto-shown on fresh games (below), reopenable
  // anytime via Menu > Guide. Marks welcomeSeen + saves on dismiss.
  const welcomeDialog = new WelcomeDialog(() => {
    if (!game.state.welcomeSeen) {
      game.state.welcomeSeen = true;
      game.save();
    }
  });

  // Named save/load slots dialog (Menu > Save Game / Load Game)
  const openSaveLoad = lazyDialog(async () => {
    const { SaveLoadDialog } = await import('./ui/SaveLoadDialog.js');
    return new SaveLoadDialog(game);
  });

  // Menu dropdown toggle
  const menuBtn = document.getElementById('btn-menu');
  const menuDropdown = document.getElementById('menu-dropdown');
  beamlinesMenu.button?.addEventListener('click', () => menuDropdown.classList.add('hidden'));
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    beamlinesMenu.close();
    menuDropdown.classList.toggle('hidden');
  });
  document.addEventListener('click', () => menuDropdown.classList.add('hidden'));
  menuDropdown.addEventListener('click', (e) => {
    const action = e.target.dataset?.action;
    if (!action) return;
    menuDropdown.classList.add('hidden');
    switch (action) {
      case 'new-game':
        scenarioPicker.open();
        break;
      case 'save-game':
        openSaveLoad('save').catch(error => console.error('[save dialog]', error));
        break;
      case 'load-game':
        openSaveLoad('load').catch(error => console.error('[load dialog]', error));
        break;
      case 'options':
        openOptions().catch(error => console.error('[options dialog]', error));
        break;
      case 'guide':
        welcomeDialog.open(game.state.scenarioRules?.career);
        break;
      case 'main-menu':
        // Save first so Continue picks up right here, then strip any demo,
        // editor, hash, or one-shot boot state that could skip the title.
        returnToMainMenu(game);
        break;
    }
  });

  // (Music player is constructed at the top of main() so it can start
  // playing during boot.)

  // Options dialog (Menu > Options) — music / view / gameplay settings.
  // Declared after musicPlayer; the menu click handler above only runs
  // post-init, so the binding is live by then.
  const openOptions = lazyDialog(async () => {
    const { OptionsDialog } = await import('./ui/OptionsDialog.js');
    return new OptionsDialog({ game, renderer, musicPlayer, inputHandler: input });
  });

  // Debug fallback: open a utility inspector for a given line id from the
  // browser console. Unblocks Phase 6 playtesting if the 3D click path
  // misbehaves. window.openUtilityInspector('line-abc123').
  window.openUtilityInspector = (lineId) => {
    if (!openUtilityInspectorForLine(game, lineId)) {
      console.warn('network not found for line', lineId);
      return null;
    }
    return true;
  };

  router.init(restoredView?.route);
  // Start the sim paused behind the title screen. game.start() spins up the
  // 1 Hz tick — upkeep, staff needs, research progress, objectives, and an
  // autosave every 30 ticks — so leaving the title screen up used to charge
  // the player for minutes of idle time and overwrite the very save they had
  // not chosen to continue yet. onContinue resumes.
  const pausedBeforeTitle = game.state.paused;
  if (titleScreen) {
    game.state.paused = true;
    game.start();
  }

  // Show the guide only after the final world is interactive.
  const maybeShowWelcome = () => {
    if (!game.state.welcomeSeen) welcomeDialog.open(game.state.scenarioRules?.career);
  };

  if (titleScreen) {
    titleScreen.ready({
      hasSave: hadSave,
      onContinue: () => {
        titleSessionActive = false;
        titleScreen.dismiss().then(() => {
          if (!pausedBeforeTitle) game.resume();
          maybeShowWelcome();
        });
      },
      onNewGame: () => scenarioPicker.open(),
    });
    // WebGL compiles pipelines synchronously during real draws. Once world
    // construction is complete, let the covered compatibility renderer
    // amortize that work before Continue; native WebGPU keeps the stricter
    // gate after its one prepared frame until the player chooses Continue.
    if (!renderer.usesNativeWebGPU()) renderer.setRenderingSuspended(false);
  }

  // Decoration textures are presentation-only and every builder has a color
  // fallback. Hydrate them after the title gate is usable, then refresh only
  // decorations; never hold TitleScreen.ready() on dozens of image decodes.
  const deferredPresentationReady = renderer.hydrateDeferredAssets()
    .catch((error) => {
      console.warn('[Renderer] Deferred decoration assets failed:', error);
    })
    // Texture hydration replaces decoration geometry. Warm that final form
    // while the title still owns input; a fast Continue waits on this same
    // promise instead of racing it on the first camera gesture.
    .then(() => (warmBootWorld && renderer.usesNativeWebGPU()
      ? renderer.prepareInteractiveLod()
      : true));

  // ── Live demo / remote-drive for watch-while-iterating ──────────────
  // 1) ?demo=1 auto-builds a showcase facility+beamline on load so
  //    http://localhost:8000/?demo=1#game animates without pasting.
  // 2) Polling public/demo-commands.json lets the agent drive the
  //    *user's* tab live (same-origin fetch) — puppeteer and user Chrome
  //    share the file via vite's static serving, not localStorage.
  window.game = game; window._renderer = renderer; // ensure global for console
  async function runDemoBuild() {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const panTo = (x, y, z) => { renderer._panX = x; renderer._panY = y; if (z) renderer.zoom = z; renderer.refresh(); };
    game.setDevMode(true);
    console.log('[demo] building showcase...');
    game.placeInfraRect(0,0,4,4,'concrete'); renderer.refresh(); await sleep(500);
    game.placeInfraRect(0,0,4,4,'officeFloor'); renderer.refresh(); await sleep(500);
    game.placeZoneRect(0,0,2,2,'controlRoom'); await sleep(250);
    game.placeZoneRect(3,0,4,2,'cafeteria'); await sleep(250);
    game.placeZoneRect(0,3,4,4,'officeSpace'); renderer.refresh(); panTo(2,2,1.2); await sleep(700);
    game.placeInfraRect(0,6,4,9,'concrete'); await sleep(350);
    game.placeInfraRect(0,6,4,9,'labFloor'); await sleep(350);
    game.placeZoneRect(0,6,4,9,'rfLab'); renderer.refresh(); panTo(2,5,1.2); await sleep(700);
    for (let c=-2;c<10;c++){ const d=game._decorationAtTile?.(c,12); if(d) game.removeDecoration(c,12,{skipRefund:true}); }
    await sleep(300);
    const src = game.beamline.placeJunction({type:'source', col:0, row:12, dir:3}); renderer.refresh(); await sleep(600);
    const far = game.beamline.placeJunction({type:'faradayCup', col:8, row:12, dir:3}); renderer.refresh(); await sleep(600);
    const pipe = game.beamline.drawPipe({junctionId:src,portName:'exit'},{junctionId:far,portName:'entry'},[{col:0,row:12},{col:8,row:12}]);
    renderer.refresh(); panTo(4,7,1.3); await sleep(800);
    let demoQuad = null;
    let demoCavity = null;
    let demoBpm = null;
    if (pipe) {
      demoQuad = game.beamline.placeOnPipe(pipe,{type:'quadrupole',position:0.25,mode:'snap'}); renderer.refresh(); await sleep(500);
      demoCavity = game.beamline.placeOnPipe(pipe,{type:'rfCavity',position:0.55,mode:'snap'}); renderer.refresh(); await sleep(500);
      demoBpm = game.beamline.placeOnPipe(pipe,{type:'bpm',position:0.85,mode:'snap'}); renderer.refresh(); await sleep(500);
    }
    // Utility gating: every ON-PIPE component is gated individually too, so
    // the showcase has to feed the quad / cavity / BPM as well as the two
    // junctions. Row 13 is the distribution row: power/vacuum/RF retain their
    // compact distribution affordances, while cooling uses a physical paired
    // cold/hot LCW manifold. Row 14 is the service row. The
    // 2856 MHz cavity needs a source covering S-band — an SSA stops at UHF,
    // and a frequency mismatch is only a soft error, so getting it wrong would
    // show a dead beam with no blocker to explain it.
    for (let c = 0; c <= 9; c++) for (const r of [13, 14]) {
      const d = game._decorationAtTile?.(c, r); if (d) game.removeDecoration(c, r, {skipRefund:true});
    }
    const panel = game.placePlaceable({type:'mainDistributionPanel', col:0, row:14});
    const pump = game.placePlaceable({type:'turboPump', col:2, row:14});
    const ioc  = game.placePlaceable({type:'rackIoc', col:4, row:14});
    const chil = game.placePlaceable({type:'chiller', col:6, row:14});
    const tank = game.placePlaceable({type:'waterTank', col:0, row:16});
    const condenser = game.placePlaceable({type:'fanCoilCooler', col:3, row:16});
    const kly  = game.placePlaceable({type:'pulsedKlystron', col:8, row:14});
    const pwrBus = game.placePlaceable({type:'powerBus', col:1, row:13});
    const vacBus = game.placePlaceable({type:'vacuumManifold', col:3, row:13});
    const rfBus  = game.placePlaceable({type:'waveguideManifold', col:5, row:13});
    const coolBus= game.placePlaceable({type:'coolingManifold', col:7, row:13});
    const wire = (util, fromId, fromPort, toId, toPort) => {
      if (fromId && toId) wireUtility(game, util, {id:fromId, port:fromPort}, {id:toId, port:toPort});
    };
    for (const [index, [id, port]] of [[src,'pwr_in'],[far,'pwr_in'],[pump,'pwr_in'],[ioc,'pwr_in'],
      [chil,'pwr_in'],[kly,'pwr_in'],[pwrBus,'bus_left']].entries()) {
      wire('powerCable', panel, `pwr_out_${index + 1}`, id, port);
    }
    for (const [id, port] of [[src,'vac_in'],[far,'vac_in'],[vacBus,'bus_left']])
      wire('vacuumPipe', pump,'vac_out', id, port);
    wire('rfWaveguide', kly,'rf_out', rfBus,'bus_left');
    wire('waterSupplyPipe', chil,'supply_cold_out', coolBus,'supply_cold');
    for (const [index, id] of [src, demoQuad, demoCavity].entries()) {
      wire('coolingWater', coolBus,`cold_${index + 1}`, id,'cool_in');
      wire('coolingWater', coolBus,`hot_${index + 1}`, id,'hot_out');
    }
    wire('waterSupplyPipe', coolBus,'supply_hot', chil,'return_hot_in');
    wire('waterSupplyPipe', condenser,'room_out', chil,'room_in');
    wire('waterSupplyPipe', chil,'reject_hot_out', condenser,'hot_in');
    for (const [id, port] of [[far,'data_in'],[demoBpm,'data_in']])
      wire('dataFiber', ioc,'data_out', id, port);
    renderer.refresh(); await sleep(500);
    // Turn the beam on once the gate has seen the wired topology.
    game.tick();
    const demoEntry = game.registry.getAll().find(e => e.sourceId === src);
    if (demoEntry && demoEntry.status !== 'running') game.toggleBeam(demoEntry.id);
    renderer.setViewMode('iso',0); renderer.refresh(); await sleep(700);
    renderer.setViewMode('top',0); renderer.refresh(); await sleep(700);
    renderer.setViewMode('iso',2); renderer.refresh(); panTo(4,7,1.3); await sleep(700);
    console.log('[demo] done — use 1/2/3 tabs, Q/E rotate, Cmd/middle-drag orbit');
  }
  const params = new URLSearchParams(location.search);
  if (params.has('demo') || location.hash.includes('demo')) {
    setTimeout(runDemoBuild, 1200);
  }
  // Expose for manual trigger: window.__btDemo()
  window.__btDemo = runDemoBuild;
  // Live polling — agent writes public/demo-commands.json, your tab executes.
  // Dev-only: never poll (or eval) on production deploys.
  let lastSeq = 0;
  if (import.meta.env.DEV) setInterval(async () => {
    try {
      const res = await fetch('demo-commands.json?'+Date.now(), {cache:'no-store'});
      if (!res.ok) return;
      const j = await res.json();
      if (!j || typeof j.seq !== 'number' || j.seq <= lastSeq) return;
      lastSeq = j.seq;
      const c = j.cmd;
      if (!c) return;
      console.log('[remote]', c);
      if (c.action === 'demo') await runDemoBuild();
      else if (c.action === 'eval' && typeof c.js === 'string') Function('game','renderer',c.js)(game, renderer);
      else if (c.action === 'reset') { localStorage.clear(); location.reload(); }
    } catch {}
  }, 800);

  // Pyodide + numpy is a ~30MB download and WASM compile. Starting it on the
  // exact Continue frame made cold hosted sessions contend with WebGPU's
  // first interactive pipeline work. Give rendering a short playable runway,
  // then start on a browser-idle slice. Explicit Designer physics remains
  // truly on-demand through BeamPhysics.computeAsync()/init().
  const startPhysics = () => {
    BeamPhysics.init().then(() => {
      game.log('Beam physics engine loaded.', 'good');
      game.recalcAllBeamlines();
      game.emit('beamlineChanged');
      if (designer.isOpen) {
        designer._recalcDraft();
        designer._renderAll();
      }
    }).catch(err => {
      game.log('Physics engine failed to load — using simplified model.', 'bad');
      console.error('BeamPhysics init error:', err);
    });
  };
  const deferredPhysicsStart = createDeferredPhysicsStart(startPhysics);
  if (titleScreen) {
    // Begin the runway once the player leaves the title for the game. New Game
    // and Scenarios reload with skipTitle set and take the branch below.
    const prevDismiss = titleScreen.dismiss.bind(titleScreen);
    let titleDismissPending = null;
    titleScreen.dismiss = (...args) => {
      if (titleDismissPending) return titleDismissPending;
      if (!renderer.usesNativeWebGPU()) {
        renderer.finishLodPreparations();
        const result = prevDismiss(...args);
        renderer.setRenderingSuspended(false);
        deferredPhysicsStart.schedule();
        titleDismissPending = Promise.resolve(result);
        return titleDismissPending;
      }
      titleScreen.showFinalizing('Finalizing graphics...');
      titleDismissPending = deferredPresentationReady
        .then(() => renderer.prepareInteractiveLod())
        .then(() => {
          const result = prevDismiss(...args);
          renderer.setRenderingSuspended(false);
          deferredPhysicsStart.schedule();
          return result;
        });
      return titleDismissPending;
    };
  } else {
    if (renderer.usesNativeWebGPU()) {
      await deferredPresentationReady;
      await renderer.prepareInteractiveLod();
    } else {
      renderer.finishLodPreparations();
    }
    renderer.setRenderingSuspended(false);
    game.start();
    maybeShowWelcome();
    deferredPhysicsStart.schedule();
  }


})();
