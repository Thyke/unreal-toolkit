// Things run through the command-line editor (UnrealEditor-Cmd): commandlets, and tasks on a source engine.
import * as path from 'node:path';
import { hostPlatform } from './engines';

export interface Commandlet {
	id: string;
	label: string;
	description: string;
	args: string[];
	/** Rewrites .uasset / .umap files; the user is asked first. */
	modifiesAssets: boolean;
}

export const COMMANDLETS: Commandlet[] = [
	{
		id: 'compileAllBlueprints',
		label: 'Compile All Blueprints',
		description: 'Compiles every Blueprint and reports the ones with errors',
		args: ['-run=CompileAllBlueprints'],
		modifiesAssets: false,
	},
	{
		id: 'fixupRedirectors',
		label: 'Fix Up Redirectors',
		description: 'Re-saves project assets that point at redirectors so the redirectors can be deleted',
		args: ['-run=ResavePackages', '-FixupRedirects', '-ProjectOnly'],
		modifiesAssets: true,
	},
	{
		id: 'resavePackages',
		label: 'Resave Packages',
		description: 'Loads and re-saves every asset of the project with the current engine version',
		args: ['-run=ResavePackages', '-ProjectOnly'],
		modifiesAssets: true,
	},
	{
		id: 'fillDerivedDataCache',
		label: 'Fill Derived Data Cache',
		description: 'Builds derived data (shaders, textures, meshes) for all project content ahead of time',
		args: ['-run=DerivedDataCache', '-fill'],
		modifiesAssets: false,
	},
];

/** Switches every unattended command-line editor run gets: no dialogs, log on stdout as UTF-8. */
export const HEADLESS_ARGS = ['-unattended', '-nopause', '-nosplash', '-nosound', '-stdout', '-FullStdOutLogOutput', '-UTF8Output'];

export function commandletArgs(uproject: string, args: string[]): string[] {
	return [uproject, ...args, ...HEADLESS_ARGS];
}

/** Splits what a user typed for a custom commandlet into arguments, honouring double quotes. */
export function splitArgs(input: string): string[] {
	// A token is a run of non-space characters and quoted stretches, so -Key="a b" stays one argument.
	return (input.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map((token) => token.replace(/"/g, ''));
}

export interface EngineTask {
	id: string;
	label: string;
	description: string;
	/** Script path relative to the engine root. */
	script: (platform: NodeJS.Platform) => string;
	args: (platform: NodeJS.Platform) => string[];
	/** Directory to run in, relative to the engine root. */
	cwd: string;
}

const build = (platform: NodeJS.Platform): string =>
	platform === 'win32' ? path.join('Engine', 'Build', 'BatchFiles', 'Build.bat') : path.join('Engine', 'Build', 'BatchFiles', hostPlatform(platform), 'Build.sh');
const rootScript = (name: string) => (platform: NodeJS.Platform): string => `${name}.${platform === 'win32' ? 'bat' : platform === 'darwin' ? 'command' : 'sh'}`;
const buildTarget = (target: string, label: string, description: string): EngineTask => ({
	id: `build${target}`,
	label,
	description,
	script: build,
	args: (platform) => [target, hostPlatform(platform), 'Development', '-WaitMutex'],
	cwd: path.join('Engine', 'Source'),
});

/** Maintenance tasks that only make sense for an engine built from source. */
export const ENGINE_TASKS: EngineTask[] = [
	{
		id: 'setup',
		label: 'Run Setup',
		description: 'Downloads binary dependencies and registers the engine (Setup script in the engine root)',
		script: rootScript('Setup'),
		// --force keeps GitDependencies from stopping to ask about overwriting changed files.
		args: () => ['--force'],
		cwd: '.',
	},
	{
		id: 'generateProjectFiles',
		label: 'Generate Engine Project Files',
		description: 'GenerateProjectFiles script in the engine root',
		script: rootScript('GenerateProjectFiles'),
		args: () => [],
		cwd: '.',
	},
	buildTarget('UnrealEditor', 'Build Unreal Editor', 'UnrealEditor, Development — a full engine build; takes a long time the first time'),
	buildTarget('ShaderCompileWorker', 'Build ShaderCompileWorker', 'Needed by the editor to compile shaders'),
	buildTarget('UnrealPak', 'Build UnrealPak', 'Needed to package projects'),
	buildTarget('UnrealInsights', 'Build Unreal Insights', 'Profiling and trace viewer'),
];
