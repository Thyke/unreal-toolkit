// Dashboard UI. Runs inside the webview; talks to the extension host through postMessage.
import type { BuildState, DashboardState, EngineInstall, FromWebview, ModuleInfo, PluginInfo, ToWebview } from '../src/core/types';

declare function acquireVsCodeApi(): { postMessage(message: FromWebview): void; getState(): unknown; setState(state: unknown): void };

type Tab = 'modules' | 'plugins' | 'engines';

interface UiState {
	tab: Tab;
	filter: string;
	open: string[];
	/** Cards folded away to leave room for the lists. */
	collapsed: string[];
}

const vscode = acquireVsCodeApi();
const app = document.getElementById('app') as HTMLElement;
const ui: UiState = { tab: 'modules', filter: '', open: [], collapsed: [], ...((vscode.getState() as Partial<UiState> | undefined) ?? {}) };
let state: DashboardState | undefined;

const send = (message: FromWebview): void => vscode.postMessage(message);
const saveUi = (): void => vscode.setState(ui);

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------------

function esc(value: unknown): string {
	return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const icon = (name: string, extra = ''): string => `<i class="codicon codicon-${name}${extra ? ` ${extra}` : ''}" aria-hidden="true"></i>`;

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function duration(ms: number): string {
	const s = Math.max(Math.round(ms / 1000), 0);
	if (s < 60) {
		return `${s}s`;
	}
	const m = Math.floor(s / 60);
	return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function moduleTypeClass(type: string | undefined): string {
	const t = (type ?? '').toLowerCase();
	if (t.startsWith('runtime') || t === 'clientonly' || t === 'serveronly' || t === 'cookedonly') {
		return 'runtime';
	}
	if (t.startsWith('editor')) {
		return 'editor';
	}
	if (t.startsWith('developer') || t === 'uncookedonly') {
		return 'developer';
	}
	return t === 'program' ? 'program' : 'other';
}

const LOGO = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.4 20.3 7.2v9.6L12 21.6 3.7 16.8V7.2Z" stroke-width="1.5"/><path d="M8.6 8.2v4.9a3.4 3.4 0 0 0 6.8 0V8.2" stroke-width="1.9"/></svg>`;

// ---------------------------------------------------------------------------------------------------------------------
// Header: project + engine
// ---------------------------------------------------------------------------------------------------------------------

/** The version, unless the engine's name already says it ("UE 5.4.4"). */
function versionChip(engine: EngineInstall): string {
	return engine.name.includes(engine.versionLabel) ? '' : `<span class="chip">${esc(engine.versionLabel)}</span>`;
}

function enginePill(s: DashboardState): string {
	const engine = s.engines.find((e) => e.id === s.activeEngineId);
	if (!engine) {
		const wanted = s.project?.engineAssociation;
		return `<button class="pill pill-warn" data-cmd="ueToolkit.selectEngine">
			<span class="pill-icon">${icon('warning')}</span>
			<span class="pill-text">
				<span class="pill-title">No engine selected</span>
				<span class="pill-sub">${wanted ? `The project asks for “${esc(wanted)}”, which was not found` : 'Choose the engine to build and launch with'}</span>
			</span>
			${icon('chevron-down', 'pill-caret')}
		</button>`;
	}
	return `<button class="pill" data-cmd="ueToolkit.selectEngine" title="Change engine">
		<span class="pill-icon">${icon('circuit-board')}</span>
		<span class="pill-text">
			<span class="pill-title"><span class="pill-name">${esc(engine.name)}</span>${versionChip(engine)}<span class="chip chip-soft">${engine.kind === 'source' ? 'Source' : 'Installed'}</span></span>
			<span class="pill-sub" title="${esc(engine.root)}">${esc(engine.root)}</span>
		</span>
		${icon('chevron-down', 'pill-caret')}
	</button>`;
}

function mismatchNotice(s: DashboardState): string {
	const project = s.project;
	const active = s.engines.find((e) => e.id === s.activeEngineId);
	if (!project || !active || !project.engineAssociation) {
		return '';
	}
	if (active.association?.toLowerCase() === project.engineAssociation.toLowerCase()) {
		return '';
	}
	const associated = s.engines.find((e) => e.id === s.associatedEngineId);
	return `<div class="notice">
		${icon('warning')}
		<div>
			<div>The .uproject is associated with <strong>${esc(project.engineAssociation)}</strong>, but builds and launches use <strong>${esc(active.name)}</strong>.</div>
			<div class="notice-actions">
				<button class="link" data-cmd="ueToolkit.switchEngineVersion" data-arg="${esc(active.id)}">Move project to ${esc(active.versionLabel)}</button>
				${associated ? `<button class="link" data-engine="${esc(associated.id)}">Use ${esc(associated.name)} instead</button>` : ''}
			</div>
		</div>
	</div>`;
}

function header(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	return `<header class="hero">
		<div class="hero-row">
			<div class="mark">${LOGO}</div>
			<div class="hero-text">
				<h1>${esc(project.name)}</h1>
				<button class="link path" data-open="${esc(project.file)}" title="Open ${esc(project.file)}">${esc(project.dir)}</button>
			</div>
			${s.projectCount > 1 ? `<button class="icon-btn" data-cmd="ueToolkit.selectProject" title="Switch project (${s.projectCount} found)">${icon('arrow-swap')}</button>` : ''}
			<button class="icon-btn" data-cmd="ueToolkit.refresh" title="Refresh">${icon('refresh')}</button>
		</div>
		${enginePill(s)}
		${mismatchNotice(s)}
	</header>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Build card
// ---------------------------------------------------------------------------------------------------------------------

function select(key: 'target' | 'configuration' | 'platform', label: string, options: { value: string; text: string }[], current: string | undefined, disabled: boolean): string {
	return `<label class="field">
		<span class="field-label">${label}</span>
		<span class="select">
			<select id="select-${key}" data-select="${key}" ${disabled || options.length < 2 ? 'disabled' : ''}>
				${options.map((o) => `<option value="${esc(o.value)}" ${o.value === current ? 'selected' : ''}>${esc(o.text)}</option>`).join('')}
			</select>
			${icon('chevron-down')}
		</span>
	</label>`;
}

function counts(errors: number, warnings: number): string {
	const parts: string[] = [];
	if (errors > 0) {
		parts.push(`<span class="count-err">${icon('error')}${errors}</span>`);
	}
	if (warnings > 0) {
		parts.push(`<span class="count-warn">${icon('warning')}${warnings}</span>`);
	}
	return parts.join('');
}

function buildDynamic(s: DashboardState): string {
	const b: BuildState = s.build;
	const ready = !!s.activeEngineId && !!s.selection.target;

	if (b.running) {
		const percent = b.progress && b.progress.total > 0 ? Math.min(Math.floor((b.progress.current / b.progress.total) * 100), 100) : undefined;
		return `<div class="btn-row">
			<button class="btn btn-danger grow" data-cmd="ueToolkit.cancelBuild">${icon('debug-stop')}Cancel</button>
		</div>
		<div class="run">
			<div class="run-head">
				<span class="run-title">${icon('loading', 'codicon-modifier-spin')}<span>${esc(b.label)}</span></span>
				<span class="run-meta">${counts(b.errors, b.warnings)}<span id="elapsed">${b.startedAt ? duration(Date.now() - b.startedAt) : ''}</span></span>
			</div>
			<div class="progress${percent === undefined ? ' indeterminate' : ''}"><div class="bar" data-width="${percent ?? 35}"></div></div>
			<div class="run-foot">
				<span class="run-detail" title="${esc(b.detail ?? '')}">${esc(b.detail || 'Starting UnrealBuildTool…')}</span>
				${b.progress ? `<span class="run-count">${b.progress.current}/${b.progress.total}${percent === undefined ? '' : ` · ${percent}%`}</span>` : ''}
			</div>
		</div>`;
	}

	let last = '';
	if (b.last) {
		const l = b.last;
		const tone = l.result === 'success' ? 'ok' : l.result === 'failed' ? 'fail' : 'idle';
		const glyph = l.result === 'success' ? 'pass-filled' : l.result === 'failed' ? 'error' : 'circle-slash';
		const verb = l.result === 'success' ? 'succeeded' : l.result === 'failed' ? `failed · exit code ${l.exitCode}` : 'cancelled';
		const body = `<span class="result-icon">${icon(glyph)}</span>
			<span class="result-text"><span class="result-title">${esc(l.label)}</span><span class="result-sub">${verb} · ${duration(l.durationMs)}</span></span>
			<span class="result-counts">${counts(l.errors, l.warnings)}</span>`;
		last =
			l.errors + l.warnings > 0
				? `<button class="result result-${tone}" data-cmd="workbench.actions.view.problems" title="Show the Problems panel">${body}</button>`
				: `<div class="result result-${tone}">${body}</div>`;
	}

	return `<div class="btn-row">
		<button class="btn btn-primary grow" data-cmd="ueToolkit.build" ${ready ? '' : 'disabled'}>${icon('tools')}Build</button>
		<button class="btn btn-quiet square" data-cmd="ueToolkit.rebuild" title="Rebuild — clean, then build" ${ready ? '' : 'disabled'}>${icon('debug-restart')}</button>
		<button class="btn btn-quiet square" data-cmd="ueToolkit.clean" title="Clean this target's build products" ${ready ? '' : 'disabled'}>${icon('clear-all')}</button>
	</div>${last}`;
}

function buildCard(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	if (project.targets.length === 0) {
		return `<section class="card">
			<h2>Build</h2>
			<p class="muted">${icon('info')} This project has no C++ targets (no <code>Source/*.Target.cs</code>), so there is nothing to compile. You can still open it in the editor.</p>
		</section>`;
	}
	const running = s.build.running;
	return `<section class="card">
		<h2>Build</h2>
		<div class="fields">
			${select('target', 'Target', project.targets.map((t) => ({ value: t.name, text: `${t.name}  ·  ${t.type}` })), s.selection.target, running)}
			<div class="fields-2">
				${select('configuration', 'Configuration', s.configurations.map((c) => ({ value: c, text: c })), s.selection.configuration, running)}
				${select('platform', 'Platform', s.platforms.map((p) => ({ value: p, text: p })), s.selection.platform, running)}
			</div>
		</div>
		<div id="build-dynamic">${buildDynamic(s)}</div>
	</section>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Launch + project actions
// ---------------------------------------------------------------------------------------------------------------------

function tile(command: string, glyph: string, title: string, sub: string, disabled = false): string {
	// The subtitle is hidden in a narrow sidebar, so it doubles as the tooltip.
	return `<button class="tile" data-cmd="${command}" title="${esc(sub.replace(/<[^>]+>/g, ''))}" ${disabled ? 'disabled' : ''}>
		<span class="tile-icon">${icon(glyph)}</span>
		<span class="tile-text"><span class="tile-title">${title}</span><span class="tile-sub">${sub}</span></span>
	</button>`;
}

/** Opening tag and clickable title of a card that can be folded away. */
function foldable(id: string, title: string): string {
	const folded = ui.collapsed.includes(id);
	return `<section class="card${folded ? ' folded' : ''}">
		<button class="card-head" data-fold="${id}" aria-expanded="${!folded}" title="${folded ? 'Show' : 'Hide'} ${title.toLowerCase()} actions"><h2>${title}</h2>${icon('chevron-down', 'fold-caret')}</button>`;
}

function launchCard(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	const noEngine = !s.activeEngineId;
	const hasTargets = project.targets.length > 0;
	return `${foldable('launch', 'Launch')}
		<div class="btn-row">
			<button class="btn btn-secondary grow" data-cmd="ueToolkit.openEditor" ${noEngine ? 'disabled' : ''}>${icon('play')}Open Editor</button>
			${hasTargets ? `<button class="btn btn-secondary grow" data-cmd="ueToolkit.buildAndOpenEditor" ${noEngine || s.build.running ? 'disabled' : ''}>${icon('run-all')}Build &amp; Open</button>` : ''}
		</div>
		<div class="tiles">
			${tile('ueToolkit.launchGame', 'game', 'Standalone Game', 'Runs with <code>-game</code>', noEngine)}
			${tile('ueToolkit.launchServerAndClient', 'server-environment', 'Server + Client', 'Dedicated server and one client', noEngine)}
			${tile('ueToolkit.debugEditor', 'debug-alt', 'Debug Editor', 'Start the editor under the debugger', noEngine || s.build.running)}
			${tile('ueToolkit.attachDebugger', 'debug-disconnect', 'Attach Debugger', 'Attach to a running editor', noEngine)}
			${tile('ueToolkit.liveCodingCompile', 'zap', 'Live Coding', 'Compile in the running editor (Ctrl+Alt+F11)', false)}
			${tile('ueToolkit.refreshTests', 'beaker', 'Automation Tests', 'List tests in the Test Explorer', noEngine)}
		</div>
	</section>`;
}

function projectCard(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	const noEngine = !s.activeEngineId;
	const noSource = !project.hasSource;
	const busy = s.build.running;
	return `${foldable('project', 'Project')}
		<div class="tiles">
			${tile('ueToolkit.generateProjectFiles', 'file-code', 'Project Files', 'Generate for VS Code or Visual Studio', noEngine || noSource || busy)}
			${tile('ueToolkit.generateCompileCommands', 'json', 'Clang Database', 'compile_commands.json for clangd', noEngine || noSource || busy)}
			${tile('ueToolkit.generateHeaders', 'symbol-structure', 'Generate Headers', 'Run UnrealHeaderTool without compiling', noEngine || noSource || busy)}
			${tile('ueToolkit.showProjectLog', 'output', 'Project Log', 'Live view of Saved/Logs', false)}
			${tile('ueToolkit.packageProject', 'package', 'Package', 'Build, cook and pak with a profile', noEngine || busy)}
			${tile('ueToolkit.runCommandlet', 'terminal', 'Commandlets', 'Compile Blueprints, fix redirectors, …', noEngine || busy)}
			${tile('ueToolkit.deepClean', 'trash', 'Deep Clean', 'Binaries, Intermediate, Saved, DDC…', busy)}
			${tile('ueToolkit.switchEngineVersion', 'versions', 'Switch Engine', 'Move the project to another version', busy)}
		</div>
	</section>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Browser: modules, plugins, engines
// ---------------------------------------------------------------------------------------------------------------------

const isOpen = (key: string): boolean => ui.open.includes(key);

function chips(names: string[], cls = ''): string {
	return names.map((n) => `<span class="chip ${cls}">${esc(n)}</span>`).join('');
}

function moduleItem(m: ModuleInfo, canBuild: boolean): string {
	const key = `m:${m.owner}/${m.name}`;
	const open = isOpen(key);
	const deps = m.publicDeps.length + m.privateDeps.length;
	return `<div class="item${open ? ' open' : ''}">
		<div class="item-head">
			<button class="item-toggle" data-toggle="${esc(key)}" aria-expanded="${open}">
				${icon('chevron-right', 'caret')}
				<span class="dot dot-${moduleTypeClass(m.type)}"></span>
				<span class="item-title">${esc(m.name)}</span>
				${m.type ? `<span class="chip chip-soft">${esc(m.type)}</span>` : ''}
			</button>
			<span class="item-actions">
				${canBuild ? `<button class="icon-btn" data-cmd="ueToolkit.buildModule" data-arg="${esc(m.name)}" title="Build only ${esc(m.name)}">${icon('tools')}</button>` : ''}
				<button class="icon-btn" data-cmd="ueToolkit.newClass" data-arg="${esc(m.name)}" title="New C++ class in ${esc(m.name)}">${icon('new-file')}</button>
				<button class="icon-btn" data-open="${esc(m.buildFile)}" title="Open ${esc(m.name)}.Build.cs">${icon('go-to-file')}</button>
			</span>
		</div>
		<div class="item-sub">${plural(m.sourceFiles, 'source')} · ${plural(m.headerFiles, 'header')} · ${deps} ${deps === 1 ? 'dependency' : 'dependencies'}</div>
		${
			open
				? `<div class="item-body">
					${m.publicDeps.length ? `<div class="kv"><span class="k">Public</span><span class="v chips">${chips(m.publicDeps)}</span></div>` : ''}
					${m.privateDeps.length ? `<div class="kv"><span class="k">Private</span><span class="v chips">${chips(m.privateDeps, 'chip-soft')}</span></div>` : ''}
					${deps === 0 ? `<div class="muted">No module dependencies found in the Build.cs.</div>` : ''}
					${m.loadingPhase ? `<div class="kv"><span class="k">Loads</span><span class="v">${esc(m.loadingPhase)}</span></div>` : ''}
					<div class="kv"><span class="k">Folder</span><span class="v"><button class="link path" data-reveal="${esc(m.dir)}" title="Reveal in file manager">${esc(m.dir)}</button></span></div>
				</div>`
				: ''
		}
	</div>`;
}

function matches(text: string): boolean {
	const f = ui.filter.trim().toLowerCase();
	return !f || text.toLowerCase().includes(f);
}

function moduleMatches(m: ModuleInfo): boolean {
	return matches([m.name, m.type ?? '', m.owner, ...m.publicDeps, ...m.privateDeps].join(' '));
}

function empty(glyph: string, text: string): string {
	return `<div class="empty-list">${icon(glyph)}<span>${text}</span></div>`;
}

function modulesList(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	const canBuild = !!s.selection.target && !!s.activeEngineId && !s.build.running;
	const groups: string[] = [];
	const own = project.modules.filter(moduleMatches);
	if (own.length > 0) {
		groups.push(`<div class="group"><div class="group-head">Project<span class="group-count">${own.length}</span></div>${own.map((m) => moduleItem(m, canBuild)).join('')}</div>`);
	}
	for (const plugin of project.plugins) {
		const mods = plugin.modules.filter(moduleMatches);
		if (mods.length > 0) {
			groups.push(
				`<div class="group"><div class="group-head">${icon('plug')}${esc(plugin.friendlyName)}<span class="group-count">${mods.length}</span></div>${mods.map((m) => moduleItem(m, canBuild)).join('')}</div>`,
			);
		}
	}
	if (groups.length === 0) {
		return ui.filter.trim() ? empty('search', 'No module matches the filter.') : empty('package', 'This project has no C++ modules.');
	}
	return groups.join('');
}

/** On/off switch that flips a plugin's Enabled flag in the .uproject. */
function pluginSwitch(name: string, enabled: boolean): string {
	return `<button class="switch${enabled ? ' on' : ''}" role="switch" aria-checked="${enabled}" data-cmd="ueToolkit.togglePlugin" data-arg="${esc(name)}" title="${enabled ? 'Enabled' : 'Disabled'} in the .uproject — click to ${enabled ? 'disable' : 'enable'}"><span></span></button>`;
}

function listTools(): string {
	if (ui.tab === 'modules') {
		return `<div class="list-tools">
			<button class="btn btn-quiet" data-cmd="ueToolkit.newClass">${icon('new-file')}New Class</button>
			<button class="btn btn-quiet" data-cmd="ueToolkit.newModule">${icon('package')}New Module</button>
		</div>`;
	}
	if (ui.tab === 'plugins') {
		return `<div class="list-tools">
			<button class="btn btn-quiet" data-cmd="ueToolkit.newPlugin">${icon('plug')}New Plugin</button>
			<button class="btn btn-quiet" data-cmd="ueToolkit.addEnginePlugin">${icon('add')}Engine Plugin</button>
		</div>`;
	}
	return '';
}

function pluginItem(p: PluginInfo): string {
	const key = `p:${p.name}`;
	const open = isOpen(key);
	const facts = [p.category, p.modules.length ? plural(p.modules.length, 'module') : '', p.hasContent ? 'content' : '', p.hasSource ? '' : 'no source'].filter(Boolean);
	return `<div class="item${open ? ' open' : ''}${p.enabled ? '' : ' item-off'}">
		<div class="item-head">
			<button class="item-toggle" data-toggle="${esc(key)}" aria-expanded="${open}">
				${icon('chevron-right', 'caret')}
				<span class="dot ${p.enabled ? 'dot-on' : 'dot-off'}" title="${p.enabled ? 'Enabled' : 'Disabled'}"></span>
				<span class="item-title">${esc(p.friendlyName)}</span>
				${p.version ? `<span class="chip chip-soft">${esc(p.version)}</span>` : ''}
			</button>
			<span class="item-actions">
				${p.hasSource ? `<button class="icon-btn" data-cmd="ueToolkit.packagePlugin" data-arg="${esc(p.name)}" title="Package ${esc(p.name)} for distribution">${icon('package')}</button>` : ''}
				<button class="icon-btn" data-open="${esc(p.file)}" title="Open ${esc(p.name)}.uplugin">${icon('go-to-file')}</button>
			</span>
			${pluginSwitch(p.name, p.enabled)}
		</div>
		${facts.length ? `<div class="item-sub">${facts.map(esc).join(' · ')}</div>` : ''}
		${
			open
				? `<div class="item-body">
					${p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
					${p.modules.length ? `<div class="kv"><span class="k">Modules</span><span class="v chips">${p.modules.map((m) => `<span class="chip"><span class="dot dot-${moduleTypeClass(m.type)}"></span>${esc(m.name)}</span>`).join('')}</span></div>` : ''}
					${p.friendlyName !== p.name ? `<div class="kv"><span class="k">Name</span><span class="v">${esc(p.name)}</span></div>` : ''}
					<div class="kv"><span class="k">Folder</span><span class="v"><button class="link path" data-reveal="${esc(p.dir)}" title="Reveal in file manager">${esc(p.dir)}</button></span></div>
				</div>`
				: ''
		}
	</div>`;
}

function pluginsList(s: DashboardState): string {
	const project = s.project;
	if (!project) {
		return '';
	}
	const local = project.plugins.filter((p) => matches([p.name, p.friendlyName, p.category ?? '', ...p.modules.map((m) => m.name)].join(' ')));
	const external = project.externalPlugins.filter((p) => matches(p.name));
	const parts: string[] = [];
	if (local.length > 0) {
		parts.push(`<div class="group"><div class="group-head">In this project<span class="group-count">${local.length}</span></div>${local.map(pluginItem).join('')}</div>`);
	}
	if (external.length > 0) {
		parts.push(`<div class="group">
			<div class="group-head">Engine &amp; Marketplace<span class="group-count">${external.length}</span></div>
			<div class="ext-list">${external.map((p) => `<div class="ext-row${p.enabled ? '' : ' item-off'}"><span class="dot ${p.enabled ? 'dot-on' : 'dot-off'}"></span><span class="item-title">${esc(p.name)}</span>${pluginSwitch(p.name, p.enabled)}</div>`).join('')}</div>
		</div>`);
	}
	if (parts.length === 0) {
		return ui.filter.trim() ? empty('search', 'No plugin matches the filter.') : empty('plug', 'This project uses no plugins.');
	}
	return parts.join('');
}

const ORIGINS: Record<EngineInstall['origin'], string> = {
	launcher: 'Epic Games Launcher',
	registry: 'Registered on this machine',
	manual: 'Added by hand',
	workspace: 'Contains this project',
};

function engineItem(e: EngineInstall, s: DashboardState): string {
	const active = e.id === s.activeEngineId;
	return `<div class="item engine${active ? ' active' : ''}">
		<div class="item-head">
			<button class="item-toggle" data-engine="${esc(e.id)}" title="${active ? 'Active engine' : 'Use this engine'}" aria-pressed="${active}">
				<span class="radio"></span>
				<span class="item-title">${esc(e.name)}</span>
				${versionChip(e)}
				<span class="chip chip-soft">${e.kind === 'source' ? 'Source' : 'Installed'}</span>
			</button>
			<span class="item-actions">
				<button class="icon-btn" data-cmd="ueToolkit.revealEngine" data-arg="${esc(e.id)}" title="Reveal in file manager">${icon('folder-opened')}</button>
				${e.removable ? `<button class="icon-btn" data-cmd="ueToolkit.removeEngine" data-arg="${esc(e.id)}" title="Remove from the list (nothing is deleted)">${icon('close')}</button>` : ''}
			</span>
		</div>
		<div class="item-sub path" title="${esc(e.root)}">${esc(e.root)}</div>
		<div class="item-sub">${ORIGINS[e.origin]}${e.id === s.associatedEngineId ? ' · <span class="accent">used by the .uproject</span>' : ''}</div>
	</div>`;
}

function enginesList(s: DashboardState): string {
	const list = s.engines.length
		? s.engines.map((e) => engineItem(e, s)).join('')
		: empty('circuit-board', 'No Unreal Engine installation was found. Add the engine folder by hand.');
	return `${list}
		<div class="btn-row list-foot">
			<button class="btn btn-secondary grow" data-cmd="ueToolkit.addEngine">${icon('add')}Add Engine Directory</button>
			${s.engines.find((e) => e.id === s.activeEngineId)?.kind === 'source' ? `<button class="btn btn-quiet square" data-cmd="ueToolkit.engineTasks" title="Engine tasks: Setup, project files, build the editor">${icon('wrench')}</button>` : ''}
			<button class="btn btn-quiet square" data-cmd="ueToolkit.rescanEngines" title="Rescan installed engines">${icon('refresh')}</button>
		</div>`;
}

function listBody(s: DashboardState): string {
	return ui.tab === 'modules' ? modulesList(s) : ui.tab === 'plugins' ? pluginsList(s) : enginesList(s);
}

function browser(s: DashboardState): string {
	const project = s.project;
	const moduleCount = project ? project.modules.length + project.plugins.reduce((n, p) => n + p.modules.length, 0) : 0;
	const pluginCount = project ? project.plugins.length + project.externalPlugins.length : 0;
	const tabs: { id: Tab; label: string; count: number }[] = project
		? [
				{ id: 'modules', label: 'Modules', count: moduleCount },
				{ id: 'plugins', label: 'Plugins', count: pluginCount },
				{ id: 'engines', label: 'Engines', count: s.engines.length },
			]
		: [{ id: 'engines', label: 'Engines', count: s.engines.length }];
	if (!tabs.some((t) => t.id === ui.tab)) {
		ui.tab = tabs[0].id;
	}
	return `<section class="card browser">
		<div class="tabs" role="tablist">
			${tabs.map((t) => `<button class="tab${t.id === ui.tab ? ' active' : ''}" role="tab" aria-selected="${t.id === ui.tab}" data-tab="${t.id}">${t.label}<span class="tab-count">${t.count}</span></button>`).join('')}
		</div>
		<div class="filter${ui.tab === 'engines' ? ' hidden' : ''}">
			${icon('search')}
			<input id="filter" type="text" placeholder="Filter by name or dependency" value="${esc(ui.filter)}" spellcheck="false" autocomplete="off">
			<button class="icon-btn${ui.filter ? '' : ' hidden'}" id="filter-clear" title="Clear filter">${icon('close')}</button>
		</div>
		${project ? listTools() : ''}
		<div id="list" class="list">${listBody(s)}</div>
	</section>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------------------

function welcome(s: DashboardState): string {
	const body = s.hasWorkspace
		? `<h1>No Unreal project here</h1>
			<p>No <code>.uproject</code> file was found in this workspace. Open the folder that contains one, or set <code>ueToolkit.projectFile</code> in the settings.</p>
			<div class="btn-row center"><button class="btn btn-primary" data-cmd="workbench.action.files.openFolder">${icon('folder-opened')}Open Folder</button><button class="btn btn-secondary" data-cmd="ueToolkit.refresh">${icon('refresh')}Look Again</button></div>`
		: `<h1>Open an Unreal project</h1>
			<p>Open the folder that contains your <code>.uproject</code> file to build, clean and launch it from here.</p>
			<div class="btn-row center"><button class="btn btn-primary" data-cmd="workbench.action.files.openFolder">${icon('folder-opened')}Open Folder</button></div>`;
	return `<section class="welcome"><div class="mark mark-lg">${LOGO}</div>${body}</section>`;
}

function applyWidths(scope: ParentNode): void {
	// Inline style attributes are blocked by the webview's content security policy, so widths are set from script.
	scope.querySelectorAll<HTMLElement>('[data-width]').forEach((el) => {
		el.style.width = `${el.dataset.width}%`;
	});
}

function render(): void {
	if (!state) {
		return;
	}
	const active = document.activeElement as HTMLInputElement | null;
	const focusId = active?.id;
	const caret = focusId === 'filter' ? active?.selectionStart : null;
	const scroll = document.scrollingElement?.scrollTop ?? 0;

	app.innerHTML = state.project
		? `<div class="layout">
				<div class="col col-main">${header(state)}${buildCard(state)}${launchCard(state)}${projectCard(state)}</div>
				<div class="col col-side">${browser(state)}</div>
			</div>`
		: `<div class="layout single"><div class="col">${welcome(state)}${browser(state)}</div></div>`;
	applyWidths(app);

	if (focusId) {
		const again = document.getElementById(focusId) as HTMLInputElement | null;
		again?.focus();
		if (again && caret !== null && caret !== undefined) {
			again.setSelectionRange(caret, caret);
		}
	}
	if (document.scrollingElement) {
		document.scrollingElement.scrollTop = scroll;
	}
}

function renderList(): void {
	const list = document.getElementById('list');
	if (state && list) {
		list.innerHTML = listBody(state);
	}
	document.getElementById('filter-clear')?.classList.toggle('hidden', !ui.filter);
}

function renderBuild(): void {
	const dynamic = document.getElementById('build-dynamic');
	if (state && dynamic) {
		dynamic.innerHTML = buildDynamic(state);
		applyWidths(dynamic);
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------------------------------

app.addEventListener('click', (event) => {
	const target = event.target as HTMLElement;
	const el = target.closest<HTMLElement>('[data-cmd],[data-open],[data-reveal],[data-toggle],[data-tab],[data-engine],[data-fold],#filter-clear');
	if (!el || (el as HTMLButtonElement).disabled) {
		return;
	}
	if (el.id === 'filter-clear') {
		ui.filter = '';
		saveUi();
		const input = document.getElementById('filter') as HTMLInputElement | null;
		if (input) {
			input.value = '';
			input.focus();
		}
		renderList();
	} else if (el.dataset.cmd) {
		send({ type: 'command', command: el.dataset.cmd, arg: el.dataset.arg });
	} else if (el.dataset.open) {
		send({ type: 'open', path: el.dataset.open });
	} else if (el.dataset.reveal) {
		send({ type: 'reveal', path: el.dataset.reveal });
	} else if (el.dataset.engine) {
		send({ type: 'select', key: 'engine', value: el.dataset.engine });
	} else if (el.dataset.toggle) {
		const key = el.dataset.toggle;
		ui.open = isOpen(key) ? ui.open.filter((k) => k !== key) : [...ui.open, key];
		saveUi();
		renderList();
	} else if (el.dataset.fold) {
		const id = el.dataset.fold;
		ui.collapsed = ui.collapsed.includes(id) ? ui.collapsed.filter((c) => c !== id) : [...ui.collapsed, id];
		saveUi();
		render();
	} else if (el.dataset.tab) {
		ui.tab = el.dataset.tab as Tab;
		saveUi();
		render();
	}
});

app.addEventListener('change', (event) => {
	const el = event.target as HTMLSelectElement;
	const key = el.dataset?.select as 'target' | 'configuration' | 'platform' | undefined;
	if (key) {
		send({ type: 'select', key, value: el.value });
	}
});

app.addEventListener('input', (event) => {
	const el = event.target as HTMLInputElement;
	if (el.id === 'filter') {
		ui.filter = el.value;
		saveUi();
		renderList();
	}
});

window.addEventListener('message', (event: MessageEvent<ToWebview>) => {
	const message = event.data;
	if (message.type === 'state') {
		state = message.state;
		render();
	} else if (message.type === 'build' && state) {
		state.build = message.build;
		renderBuild();
	}
});

setInterval(() => {
	const elapsed = document.getElementById('elapsed');
	if (elapsed && state?.build.running && state.build.startedAt) {
		elapsed.textContent = duration(Date.now() - state.build.startedAt);
	}
}, 1000);

send({ type: 'ready' });
