// Data shapes shared by the extension host and the dashboard webview. No runtime code, no vscode imports.

export interface EngineVersion {
	major: number;
	minor: number;
	patch: number;
	changelist?: number;
	branch?: string;
}

/** Where an engine entry came from. */
export type EngineOrigin = 'launcher' | 'registry' | 'manual' | 'workspace';

export interface EngineInstall {
	/** Normalised root path; stable across sessions. */
	id: string;
	name: string;
	/** Folder that contains `Engine/`. */
	root: string;
	version?: EngineVersion;
	/** "5.4.4", or "unknown" when Build.version could not be read. */
	versionLabel: string;
	/** `installed` = Launcher / installed build, `source` = built from source. */
	kind: 'installed' | 'source';
	origin: EngineOrigin;
	/** Value a .uproject uses in `EngineAssociation` to point at this engine, when it has one. */
	association?: string;
	/** True for entries that live in the `ueToolkit.engines` setting. */
	removable: boolean;
}

export type TargetType = 'Editor' | 'Game' | 'Client' | 'Server' | 'Program';

export interface TargetInfo {
	name: string;
	type: TargetType;
	file: string;
}

export interface ModuleInfo {
	name: string;
	dir: string;
	buildFile: string;
	/** Module type from the .uproject / .uplugin descriptor (Runtime, Editor, …), when listed there. */
	type?: string;
	loadingPhase?: string;
	publicDeps: string[];
	privateDeps: string[];
	sourceFiles: number;
	headerFiles: number;
	/** "project", or the name of the plugin that owns the module. */
	owner: string;
}

export interface PluginInfo {
	name: string;
	friendlyName: string;
	file: string;
	dir: string;
	version?: string;
	category?: string;
	description?: string;
	enabled: boolean;
	hasContent: boolean;
	hasSource: boolean;
	modules: ModuleInfo[];
}

/** A plugin the .uproject references that does not live in the project's Plugins folder. */
export interface PluginRef {
	name: string;
	enabled: boolean;
}

export interface ProjectInfo {
	name: string;
	file: string;
	dir: string;
	engineAssociation: string;
	hasSource: boolean;
	targets: TargetInfo[];
	modules: ModuleInfo[];
	plugins: PluginInfo[];
	externalPlugins: PluginRef[];
}

export interface BuildSelection {
	target?: string;
	configuration: string;
	platform: string;
}

export type BuildAction = 'build' | 'rebuild' | 'clean' | 'headers' | 'projectFiles' | 'clangDatabase' | 'package' | 'packagePlugin' | 'commandlet' | 'engineTask';
export type BuildResult = 'success' | 'failed' | 'cancelled';

export interface BuildState {
	running: boolean;
	action?: BuildAction;
	label?: string;
	startedAt?: number;
	progress?: { current: number; total: number };
	detail?: string;
	errors: number;
	warnings: number;
	last?: {
		action: BuildAction;
		label: string;
		result: BuildResult;
		exitCode: number;
		durationMs: number;
		errors: number;
		warnings: number;
		finishedAt: number;
	};
}

export interface DashboardState {
	hasWorkspace: boolean;
	project?: ProjectInfo;
	/** Number of .uproject files found in the workspace. */
	projectCount: number;
	engines: EngineInstall[];
	activeEngineId?: string;
	/** Engine the .uproject's EngineAssociation resolves to, if any. */
	associatedEngineId?: string;
	selection: BuildSelection;
	configurations: string[];
	platforms: string[];
	build: BuildState;
}

export type ToWebview = { type: 'state'; state: DashboardState } | { type: 'build'; build: BuildState };

export type FromWebview =
	| { type: 'ready' }
	| { type: 'command'; command: string; arg?: string }
	| { type: 'select'; key: 'target' | 'configuration' | 'platform' | 'engine'; value: string }
	| { type: 'open'; path: string }
	| { type: 'reveal'; path: string };
