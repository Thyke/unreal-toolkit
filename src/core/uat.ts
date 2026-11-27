// AutomationTool (RunUAT) command lines: packaging a project with BuildCookRun and a plugin with BuildPlugin.
import * as path from 'node:path';
import type { EngineInstall } from './types';

/** One saved way of packaging the project. Stored in the `ueToolkit.packaging.profiles` setting. */
export interface PackageProfile {
	name: string;
	platform: string;
	configuration: string;
	/** Target to package; empty lets AutomationTool pick the project's game target. */
	target: string;
	/** Compile the game before packaging. */
	build: boolean;
	/** Cook content. Off reuses what an earlier run cooked. */
	cook: boolean;
	/** Put content into .pak files. */
	pak: boolean;
	/** Use the IoStore container format (.utoc/.ucas) on top of pak. */
	iostore: boolean;
	compressed: boolean;
	/** Include the prerequisites installer (Windows). */
	prerequisites: boolean;
	/** Keep debug symbols in the packaged build. */
	debugInfo: boolean;
	/** Also package a dedicated server (needs a source engine and a Server target). */
	server: boolean;
	/** Where the finished build is copied. May use ${projectDir} and ${profile}; relative paths are relative to the project. */
	archiveDirectory: string;
	/** Maps to cook; empty cooks what the project settings say. */
	maps: string[];
	extraArgs: string[];
}

export const DEFAULT_ARCHIVE_DIRECTORY = '${projectDir}/Saved/Packages/${profile}';

export function defaultProfile(name: string, platform: string): PackageProfile {
	return {
		name,
		platform,
		configuration: 'Development',
		target: '',
		build: true,
		cook: true,
		pak: true,
		iostore: true,
		compressed: true,
		prerequisites: false,
		debugInfo: true,
		server: false,
		archiveDirectory: DEFAULT_ARCHIVE_DIRECTORY,
		maps: [],
		extraArgs: [],
	};
}

/** Fills in whatever a hand-edited settings entry leaves out. Returns undefined for entries without a name. */
export function normalizeProfile(raw: unknown, hostPlatform: string): PackageProfile | undefined {
	if (typeof raw !== 'object' || raw === null) {
		return undefined;
	}
	const r = raw as Record<string, unknown>;
	const name = typeof r.name === 'string' ? r.name.trim() : '';
	if (!name) {
		return undefined;
	}
	const base = defaultProfile(name, hostPlatform);
	const text = (key: keyof PackageProfile): string => (typeof r[key] === 'string' && r[key] ? (r[key] as string) : (base[key] as string));
	const flag = (key: keyof PackageProfile): boolean => (typeof r[key] === 'boolean' ? (r[key] as boolean) : (base[key] as boolean));
	const list = (key: keyof PackageProfile): string[] => (Array.isArray(r[key]) ? (r[key] as unknown[]).filter((v): v is string => typeof v === 'string') : []);
	return {
		name,
		platform: text('platform'),
		configuration: text('configuration'),
		target: typeof r.target === 'string' ? r.target : '',
		build: flag('build'),
		cook: flag('cook'),
		pak: flag('pak'),
		iostore: flag('iostore'),
		compressed: flag('compressed'),
		prerequisites: flag('prerequisites'),
		debugInfo: flag('debugInfo'),
		server: flag('server'),
		archiveDirectory: text('archiveDirectory'),
		maps: list('maps'),
		extraArgs: list('extraArgs'),
	};
}

export function resolveArchiveDirectory(profile: Pick<PackageProfile, 'archiveDirectory' | 'name'>, projectDir: string): string {
	const safeName = profile.name.replace(/[<>:"/\\|?*]+/g, '_');
	const expanded = (profile.archiveDirectory || DEFAULT_ARCHIVE_DIRECTORY).replace(/\$\{projectDir\}/g, projectDir).replace(/\$\{profile\}/g, safeName);
	return path.resolve(projectDir, expanded);
}

export interface PackageContext {
	uproject: string;
	projectDir: string;
	engineKind: EngineInstall['kind'];
}

/**
 * BuildCookRun arguments for a profile. These are the switches the editor's "Package Project" passes, minus the
 * ones that assume the editor is already running and built.
 */
export function buildCookRunArgs(profile: PackageProfile, context: PackageContext): string[] {
	const args = ['BuildCookRun', `-project=${context.uproject}`, '-noP4', '-utf8output', '-unattended'];
	if (context.engineKind === 'installed') {
		// An installed engine ships AutomationTool prebuilt and must not try to rebuild engine tools.
		args.push('-installed', '-nocompile', '-nocompileuat');
	}
	args.push(`-platform=${profile.platform}`, `-clientconfig=${profile.configuration}`);
	if (profile.target) {
		args.push(`-target=${profile.target}`);
	}
	if (profile.server) {
		args.push('-server', `-serverplatform=${profile.platform}`, `-serverconfig=${profile.configuration}`);
	}
	if (profile.build) {
		args.push('-build');
	}
	args.push(profile.cook ? '-cook' : '-skipcook');
	if (profile.maps.length > 0) {
		args.push(`-map=${profile.maps.join('+')}`);
	}
	args.push('-stage', '-package');
	if (profile.pak) {
		args.push('-pak');
		if (profile.iostore) {
			args.push('-iostore');
		}
	}
	if (profile.compressed) {
		args.push('-compressed');
	}
	if (profile.prerequisites) {
		args.push('-prereqs');
	}
	if (!profile.debugInfo) {
		args.push('-nodebuginfo');
	}
	args.push('-archive', `-archivedirectory=${resolveArchiveDirectory(profile, context.projectDir)}`);
	return [...args, ...profile.extraArgs];
}

export interface PluginPackageOptions {
	targetPlatforms: string[];
	engineKind: EngineInstall['kind'];
	/** Do not write the engine version into the packaged descriptor. */
	unversioned?: boolean;
}

/** BuildPlugin arguments: compiles the plugin for the host editor and the given platforms and copies it to `outputDir`. */
export function buildPluginArgs(uplugin: string, outputDir: string, options: PluginPackageOptions): string[] {
	const args = ['BuildPlugin', `-Plugin=${uplugin}`, `-Package=${outputDir}`, '-utf8output', '-unattended'];
	if (options.targetPlatforms.length > 0) {
		args.push(`-TargetPlatforms=${options.targetPlatforms.join('+')}`);
	}
	if (options.engineKind === 'installed') {
		args.push('-Rocket');
	}
	if (options.unversioned) {
		args.push('-Unversioned');
	}
	return args;
}

/** BuildPlugin refuses to package into the plugin's own folder; this is the check for it. */
export function isInsidePlugin(pluginDir: string, outputDir: string): boolean {
	const rel = path.relative(path.resolve(pluginDir), path.resolve(outputDir));
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
