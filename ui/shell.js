// The desktop-style shell: a collapsible sidebar, the main view, an inspector
// and a terminal dock, each resizable by pointer or keyboard. Layout is saved
// per project through the local runtime. The shell only arranges existing
// views; it never changes what an agent may do.
const DEFAULT_LAYOUT = Object.freeze({ sidebar: 248, sidebarCollapsed: false, inspector: 312, inspectorOpen: true, inspectorTab: 'activity', dock: 260, dockOpen: false, focus: false, sections: {} });
const LIMITS = { sidebar: [180, 360], inspector: [240, 520], dock: [120, 720] };
const clamp = (name, value) => Math.round(Math.min(LIMITS[name][1], Math.max(LIMITS[name][0], value)));

export function createShell({ api, notice, onNewConversation, onOpenThread, onLayoutChange = () => {}, terminal }) {
  const $ = id => document.getElementById(id);
  // narrow: sidebar becomes a drawer; compact: the inspector becomes a drawer.
  const shell = $('app-shell'), narrow = matchMedia('(max-width: 900px)'), compact = matchMedia('(max-width: 1180px)');
  let layout = structuredClone(DEFAULT_LAYOUT), saveTimer, loaded = false;
  const terminalPanel = $('terminal-panel'), terminalHome = terminalPanel.parentElement, terminalAnchor = $('terminal-docked-note');

  function persist(patch) {
    if (!loaded) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api('ui-state', 'PATCH', { layout: patch ?? layout }).catch(error => notice(`Layout was not saved: ${error.message}`)), 400);
  }
  function apply() {
    shell.style.setProperty('--sidebar-w', `${layout.sidebar}px`);
    shell.style.setProperty('--inspector-w', `${layout.inspector}px`);
    shell.style.setProperty('--dock-h', `${layout.dock}px`);
    shell.classList.toggle('sidebar-collapsed', layout.sidebarCollapsed && !narrow.matches);
    shell.classList.toggle('inspector-closed', !layout.inspectorOpen);
    shell.classList.toggle('focus-mode', layout.focus);
    shell.classList.toggle('dock-open', layout.dockOpen);
    $('sidebar-toggle').setAttribute('aria-expanded', String(!layout.sidebarCollapsed));
    $('sidebar-toggle').setAttribute('aria-label', layout.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
    $('inspector-toggle').setAttribute('aria-expanded', String(compact.matches ? shell.classList.contains('inspector-drawer-open') : layout.inspectorOpen));
    $('focus-toggle').setAttribute('aria-pressed', String(layout.focus));
    $('dock-toggle').setAttribute('aria-expanded', String(layout.dockOpen));
    $('dock').hidden = !layout.dockOpen;
    placeTerminal();
    for (const toggle of document.querySelectorAll('.nav-section-toggle')) {
      const name = toggle.dataset.section, open = layout.sections[name] ?? toggle.dataset.defaultOpen === 'true';
      toggle.setAttribute('aria-expanded', String(open));
      $(toggle.getAttribute('aria-controls')).hidden = !open;
    }
    selectInspectorTab(layout.inspectorTab, { focus: false, save: false });
    onLayoutChange(layout);
  }
  function change(patch, { save = true } = {}) { layout = { ...layout, ...patch }; apply(); if (save) persist(patch); }

  // The terminal session lives in one panel; docking moves that panel so the
  // running shell keeps its output and connection.
  function placeTerminal() {
    const target = layout.dockOpen ? $('dock-body') : terminalHome;
    if (terminalPanel.parentElement !== target) {
      if (layout.dockOpen) target.append(terminalPanel); else terminalHome.insertBefore(terminalPanel, terminalAnchor);
      requestAnimationFrame(() => terminal?.resize());
    }
    terminalAnchor.hidden = !layout.dockOpen;
  }

  // Sidebar: collapse on desktop, a drawer on narrow windows.
  $('sidebar-toggle').onclick = () => change({ sidebarCollapsed: !layout.sidebarCollapsed });
  $('menu-toggle').onclick = () => openDrawer(!shell.classList.contains('drawer-open'));
  function openDrawer(open) {
    shell.classList.toggle('drawer-open', open);
    $('menu-toggle').setAttribute('aria-expanded', String(open));
    if (open) $('sidebar').querySelector('button')?.focus();
  }
  $('drawer-scrim').onclick = () => { openDrawer(false); setInspectorDrawer(false); };
  narrow.addEventListener('change', () => { openDrawer(false); shell.classList.remove('inspector-drawer-open'); apply(); });
  compact.addEventListener('change', () => { setInspectorDrawer(false); apply(); });
  function setInspectorDrawer(open) { shell.classList.toggle('inspector-drawer-open', open); $('inspector-toggle').setAttribute('aria-expanded', String(open)); if (open) $('inspector').querySelector('[role="tab"][aria-selected="true"]')?.focus(); }
  for (const toggle of document.querySelectorAll('.nav-section-toggle')) {
    toggle.onclick = () => {
      const name = toggle.dataset.section, open = toggle.getAttribute('aria-expanded') !== 'true';
      if (layout.sidebarCollapsed && !narrow.matches) { change({ sidebarCollapsed: false, sections: { ...layout.sections, [name]: true } }); return; }
      change({ sections: { ...layout.sections, [name]: open } }, { save: false });
      persist({ sections: { [name]: open } });
    };
  }

  // Inspector tabs follow the ARIA tabs pattern: arrows move, selection follows focus.
  const inspectorTabs = [...document.querySelectorAll('#inspector [role="tab"]')];
  function selectInspectorTab(name, { focus = true, save = true } = {}) {
    for (const tab of inspectorTabs) {
      const on = tab.dataset.panel === name;
      tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !on;
      if (on && focus) tab.focus();
    }
    if (save && layout.inspectorTab !== name) { layout.inspectorTab = name; persist({ inspectorTab: name }); }
  }
  inspectorTabs.forEach((tab, index) => {
    tab.onclick = () => selectInspectorTab(tab.dataset.panel);
    tab.onkeydown = event => {
      const move = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: inspectorTabs.length - 1 - index }[event.key];
      if (move === undefined) return;
      event.preventDefault(); selectInspectorTab(inspectorTabs[(index + move + inspectorTabs.length) % inspectorTabs.length].dataset.panel);
    };
  });
  function showInspector(tab) {
    if (compact.matches) setInspectorDrawer(true);
    else if (!layout.inspectorOpen || layout.focus) change({ inspectorOpen: true, focus: false });
    if (tab) selectInspectorTab(tab);
  }
  $('inspector-toggle').onclick = () => {
    if (compact.matches) { setInspectorDrawer(!shell.classList.contains('inspector-drawer-open')); return; }
    change({ inspectorOpen: !layout.inspectorOpen });
  };
  $('inspector-close').onclick = () => { if (compact.matches) setInspectorDrawer(false); else change({ inspectorOpen: false }); $('inspector-toggle').focus(); };
  $('focus-toggle').onclick = () => change({ focus: !layout.focus });
  $('dock-toggle').onclick = () => change({ dockOpen: !layout.dockOpen });
  $('terminal-undock').onclick = () => change({ dockOpen: false });
  $('dock-close').onclick = () => { change({ dockOpen: false }); $('dock-toggle').focus(); };
  $('new-conversation').onclick = () => { openDrawer(false); onNewConversation(); };

  // Resizable regions. Keyboard: arrows move 16 px (Shift: 64 px), Home/End jump to the limits.
  function splitter(element, name, { axis, invert }) {
    const [min, max] = LIMITS[name];
    element.setAttribute('aria-valuemin', String(min)); element.setAttribute('aria-valuemax', String(max));
    const show = () => element.setAttribute('aria-valuenow', String(layout[name]));
    element.addEventListener('pointerdown', event => {
      event.preventDefault(); element.setPointerCapture(event.pointerId);
      const start = axis === 'x' ? event.clientX : event.clientY, base = layout[name];
      const move = moveEvent => { const delta = (axis === 'x' ? moveEvent.clientX : moveEvent.clientY) - start; change({ [name]: clamp(name, base + (invert ? -delta : delta)) }, { save: false }); show(); };
      const up = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', up); persist({ [name]: layout[name] }); if (name === 'dock') terminal?.resize(); };
      element.addEventListener('pointermove', move); element.addEventListener('pointerup', up);
    });
    element.addEventListener('keydown', event => {
      const step = event.shiftKey ? 64 : 16, grow = axis === 'x' ? 'ArrowRight' : 'ArrowDown', shrink = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
      let value = layout[name];
      if (event.key === grow) value += invert ? -step : step; else if (event.key === shrink) value -= invert ? -step : step;
      else if (event.key === 'Home') value = min; else if (event.key === 'End') value = max; else return;
      event.preventDefault(); change({ [name]: clamp(name, value) }); show(); if (name === 'dock') terminal?.resize();
    });
    show();
  }
  splitter($('sidebar-splitter'), 'sidebar', { axis: 'x', invert: false });
  splitter($('inspector-splitter'), 'inspector', { axis: 'x', invert: true });
  splitter($('dock-splitter'), 'dock', { axis: 'y', invert: true });

  document.addEventListener('keydown', event => {
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'Escape' && shell.classList.contains('inspector-drawer-open')) { setInspectorDrawer(false); $('inspector-toggle').focus(); return; }
    if (event.key === 'Escape' && shell.classList.contains('drawer-open')) { openDrawer(false); $('menu-toggle').focus(); return; }
    if (!mod || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b' && !event.shiftKey) { event.preventDefault(); narrow.matches ? openDrawer(!shell.classList.contains('drawer-open')) : change({ sidebarCollapsed: !layout.sidebarCollapsed }); }
    else if (key === 'j' && !event.shiftKey) { event.preventDefault(); change({ dockOpen: !layout.dockOpen }); }
    else if (key === 'i' && event.shiftKey) { event.preventDefault(); if (compact.matches) setInspectorDrawer(!shell.classList.contains('inspector-drawer-open')); else layout.inspectorOpen ? change({ inspectorOpen: false }) : showInspector(); }
  });

  // A view change closes the narrow-window drawer and makes sure the active
  // destination's section is open so its highlight is visible.
  function viewChanged(view) {
    openDrawer(false);
    const button = document.querySelector(`.side-nav [data-tab="${view}"]`), section = button?.closest('.nav-sub');
    if (section?.hidden) {
      const toggle = document.querySelector(`[aria-controls="${section.id}"]`);
      change({ sections: { ...layout.sections, [toggle.dataset.section]: true } }, { save: false });
    }
  }

  function renderRecent(threads) {
    const recent = threads.filter(t => t.status !== 'archived').slice(0, 8), list = $('recent-threads');
    if (!recent.length) { const empty = document.createElement('li'); empty.className = 'nav-empty'; empty.textContent = 'No conversations yet'; list.replaceChildren(empty); return; }
    list.replaceChildren(...recent.map(thread => {
      const item = document.createElement('li'), button = document.createElement('button');
      button.type = 'button'; button.className = 'recent-thread'; button.textContent = thread.title || 'Untitled conversation';
      button.title = thread.title || 'Untitled conversation';
      button.onclick = () => { openDrawer(false); onOpenThread(thread.id); };
      item.append(button); return item;
    }));
  }

  function updateStatus({ state, config, demo }) {
    const project = state.root.split('/').filter(Boolean).at(-1) || state.root;
    $('status-project').textContent = `Project: ${project}`; $('status-project').title = state.root;
    $('project-name').textContent = project; $('project-name').title = state.root;
    const route = config?.routes?.default, provider = route && config.providers?.[route];
    const running = state.jobs.find(j => j.status === 'running'), lastModel = running?.events?.filter(e => e.type === 'model-request').at(-1);
    $('status-model').textContent = lastModel ? `Model: ${lastModel.model || lastModel.provider}` : provider ? `Default route: ${route}${provider.model ? ` · ${provider.model}` : ''}` : 'No default model route';
    $('status-demo').textContent = demo === undefined ? '' : demo ? 'Offline demo: scripted, not live AI' : 'Live model replies';
    $('status-demo').hidden = demo === undefined;
    $('status-demo').dataset.demo = String(Boolean(demo));
    const waiting = state.approvals.length;
    $('status-approvals').hidden = !waiting;
    $('status-approvals').textContent = `${waiting} waiting for approval`;
    $('status-run').textContent = running ? `Running: ${running.team?.name || running.kind || 'task'}` : 'Idle';
  }
  $('status-approvals').onclick = () => { showInspector('activity'); $('inspector-approvals').querySelector('h3')?.focus(); };

  return {
    async load() {
      try { const saved = await api('ui-state'); layout = { ...structuredClone(DEFAULT_LAYOUT), ...saved.layout, sections: { ...saved.layout?.sections } }; return saved; }
      catch (error) { notice(`Saved layout could not be loaded: ${error.message}`); return {}; }
      finally { loaded = true; apply(); }
    },
    layout: () => ({ ...layout }),
    change, viewChanged, renderRecent, updateStatus, showInspector,
    toggleSidebar: () => change({ sidebarCollapsed: !layout.sidebarCollapsed }),
    toggleInspector: () => change({ inspectorOpen: !layout.inspectorOpen }),
    toggleDock: () => change({ dockOpen: !layout.dockOpen }),
    toggleFocus: () => change({ focus: !layout.focus }),
  };
}
