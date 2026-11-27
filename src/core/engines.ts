// Finding, validating and describing Unreal Engine installations. No vscode imports, so it can be unit tested.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { EngineInstall, EngineOrigin, EngineVersion } from './types';
import { exists, parseJsonLenient } from './util';

const BUILDS_KEY = 'HKCU\\Software\\Epic Games\\Unreal Engine\\Builds';
const INSTALLED_KEY = 'HKLM\\SOFTWARE\\EpicGames\\Unreal Engine';

export function engineId(root: string): string {
	let p = path.resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
	if (process.platform === 'win32') {
		p = p.toLowerCase();
	}
	return p;
}

/**
 * Accepts whatever folder the user picked (the root, its `Engine` folder, or something just inside it)
 * and returns the engine root, or undefined when it is not an engine.
 */
export async function resolveEngineRoot(picked: string): Promise<string | undefined> {
	let dir = path.resolve(picked);
	for (let i = 0; i < 4; i++) {
		if (await exists(path.join(dir, 'Engine', 'Build', 'Build.version'))) {
			return dir;
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	return undefined;
}

export async function readEngineVersion(root: string): Promise<EngineVersion | undefined> {
	try {
		const raw = await fs.readFile(path.join(root, 'Engine', 'Build', 'Build.version'), 'utf8');
		const json = parseJsonLenient(raw) as Record<string, unknown>;
		const major = Number(json.MajorVersion);
		const minor = Number(json.MinorVersion);
		if (!Number.isFinite(major) || !Number.isFinite(minor)) {
			return undefined;
		}
		return {
			major,
			minor,
			patch: Number(json.PatchVersion) || 0,
			changelist: Number(json.Changelist) || undefined,
			branch: typeof json.BranchName === 'string' ? json.BranchName.replace(/\+/g, '/') : undefined,
		};
	} catch {
		return undefined;
	}
}

export function versionLabel(v: EngineVersion | undefined): string {
	return v ? `${v.major}.${v.minor}.${v.patch}` : 'unknown';
}

/** Builds an EngineInstall for a folder, or undefined when the folder is not an engine root. */
export async function inspectEngine(
	root: string,
	origin: EngineOrigin,
	opts: { name?: string; association?: string } = {},
): Promise<EngineInstall | undefined> {
	const resolved = path.resolve(root);
	if (!(await exists(path.join(resolved, 'Engine', 'Build', 'Build.version')))) {
		return undefined;
	}
	const version = await readEngineVersion(resolved);
	const installed = await exists(path.join(resolved, 'Engine', 'Build', 'InstalledBuild.txt'));
	const label = versionLabel(version);
	return {
		id: engineId(resolved),
		name: opts.name?.trim() || `UE ${label}`,
		root: resolved,
		version,
		versionLabel: label,
		kind: installed ? 'installed' : 'source',
		origin,
		association: opts.association,
		removable: origin === 'manual',
	};
}

export interface EnginePaths {
	/** Script that runs UnrealBuildTool. */
	buildScript: string;
	/** Directory UnrealBuildTool resolves relative source paths against. */
	sourceDir: string;
	binariesDir: string;
}

export function hostPlatform(platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32' ? 'Win64' : platform === 'darwin' ? 'Mac' : 'Linux';
}

export function enginePaths(engine: Pick<EngineInstall, 'root'>, platform: NodeJS.Platform = process.platform): EnginePaths {
	const batch = path.join(engine.root, 'Engine', 'Build', 'BatchFiles');
	const host = hostPlatform(platform);
	return {
		buildScript: platform === 'win32' ? path.join(batch, 'Build.bat') : path.join(batch, host, 'Build.sh'),
		sourceDir: path.join(engine.root, 'Engine', 'Source'),
		binariesDir: path.join(engine.root, 'Engine', 'Binaries', host),
	};
}

/**
 * Editor executables to try, best match first. Non-Development editor builds have their own executable
 * (UnrealEditor-Win64-DebugGame.exe); the plain one is the fallback.
 */
export function editorExecutableCandidates(
	engine: Pick<EngineInstall, 'root' | 'version'>,
	configuration: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const host = hostPlatform(platform);
	const base = engine.version && engine.version.major < 5 ? 'UE4Editor' : 'UnrealEditor';
	const bin = enginePaths(engine, platform).binariesDir;
	const names = configuration && configuration !== 'Development' ? [`${base}-${host}-${configuration}`, base] : [base];
	return names.map((name) => {
		if (platform === 'win32') {
			return path.join(bin, `${name}.exe`);
		}
		if (platform === 'darwin') {
			return path.join(bin, `${name}.app`, 'Contents', 'MacOS', name);
		}
		return path.join(bin, name);
	});
}

/**
 * Command-line editor executables to try, best match first. The -Cmd variant writes its log to stdout and
 * opens no window; the plain editor is the fallback.
 */
export function editorCmdCandidates(
	engine: Pick<EngineInstall, 'root' | 'version'>,
	configuration: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const host = hostPlatform(platform);
	const base = engine.version && engine.version.major < 5 ? 'UE4Editor' : 'UnrealEditor';
	const bin = enginePaths(engine, platform).binariesDir;
	const ext = platform === 'win32' ? '.exe' : '';
	const names = configuration && configuration !== 'Development' ? [`${base}-${host}-${configuration}-Cmd`, `${base}-Cmd`] : [`${base}-Cmd`];
	return [...names.map((name) => path.join(bin, `${name}${ext}`)), ...editorExecutableCandidates(engine, configuration, platform)];
}

/** RunUAT script of an engine. */
export function uatScript(engine: Pick<EngineInstall, 'root'>, platform: NodeJS.Platform = process.platform): string {
	return path.join(engine.root, 'Engine', 'Build', 'BatchFiles', platform === 'win32' ? 'RunUAT.bat' : 'RunUAT.sh');
}
export function findEngineForAssociation(engines: EngineInstall[], association: string): EngineInstall | undefined {
	if (!association) {
		return undefined;
	}
	const wanted = association.toLowerCase();
	return engines.find((e) => e.association?.toLowerCase() === wanted);
}

// ---------------------------------------------------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------------------------------------------------

interface Found {
	root: string;
	origin: EngineOrigin;
	association?: string;
	name?: string;
}

function run(file: string, args: string[]): Promise<string> {
	return new Promise((resolve) => {
		execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => resolve(error ? '' : String(stdout)));
	});
}

/** Parses `reg query` output into { key, name, value } triples for REG_SZ values. */
export function parseRegQuery(output: string): { key: string; name: string; value: string }[] {
	const rows: { key: string; name: string; value: string }[] = [];
	let key = '';
	for (const line of output.split(/\r?\n/)) {
		if (/^HKEY_/i.test(line)) {
			key = line.trim();
			continue;
		}
		const m = /^\s{4}(.+?)\s{4}REG_(?:EXPAND_)?SZ\s{4}(.*)$/.exec(line);
		if (m) {
			rows.push({ key, name: m[1], value: m[2].trim() });
		}
	}
	return rows;
}

async function windowsEngines(): Promise<Found[]> {
	const found: Found[] = [];

	// Epic Games Launcher manifest.
	const dat = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat');
	found.push(...(await launcherManifest(dat)));

	// Launcher installs also register themselves here: <key>\<version>\InstalledDirectory.
	for (const row of parseRegQuery(await run('reg', ['query', INSTALLED_KEY, '/s', '/v', 'InstalledDirectory']))) {
		const version = row.key.split('\\').pop() ?? '';
		found.push({ root: row.value, origin: 'launcher', association: version });
	}

	// Source builds and custom installs: value name is the association (a GUID or a plain label like "5.8").
	for (const row of parseRegQuery(await run('reg', ['query', BUILDS_KEY]))) {
		found.push({ root: row.value, origin: 'registry', association: row.name });
	}
	return found;
}

async function launcherManifest(file: string): Promise<Found[]> {
	try {
		const json = parseJsonLenient(await fs.readFile(file, 'utf8')) as { InstallationList?: { AppName?: string; InstallLocation?: string }[] };
		const found: Found[] = [];
		for (const entry of json.InstallationList ?? []) {
			const m = /^UE_(\d+\.\d+)/.exec(entry.AppName ?? '');
			if (m && entry.InstallLocation) {
				found.push({ root: entry.InstallLocation, origin: 'launcher', association: m[1] });
			}
		}
		return found;
	} catch {
		return [];
	}
}

/** Mac and Linux keep source-build registrations in an ini file: `[Installations]` then `GUID=path`. */
export function parseInstallIni(text: string): { name: string; value: string }[] {
	const rows: { name: string; value: string }[] = [];
	let inSection = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('[')) {
			inSection = /^\[Installations\]$/i.test(line);
			continue;
		}
		const eq = line.indexOf('=');
		if (inSection && eq > 0) {
			rows.push({ name: line.slice(0, eq).trim(), value: line.slice(eq + 1).trim() });
		}
	}
	return rows;
}

async function unixEngines(): Promise<Found[]> {
	const found: Found[] = [];
	for (const ini of [installIniPath()]) {
		try {
			for (const row of parseInstallIni(await fs.readFile(ini, 'utf8'))) {
				found.push({ root: row.value, origin: 'registry', association: row.name });
			}
		} catch {
			// not present
		}
	}
	if (process.platform === 'darwin') {
		found.push(...(await launcherManifest('/Users/Shared/Epic/UnrealEngineLauncher/LauncherInstalled.dat')));
	}
	return found;
}

export interface ManualEngine {
	name?: string;
	path: string;
}

/**
 * Lists every engine this machine knows about plus the ones added by hand. Entries pointing at the same folder
 * are merged: the hand-written name wins, the registered association is kept.
 */
export async function discoverEngines(manual: ManualEngine[] = [], extraRoots: string[] = []): Promise<EngineInstall[]> {
	const found: Found[] = process.platform === 'win32' ? await windowsEngines() : await unixEngines();
	for (const root of extraRoots) {
		found.push({ root, origin: 'workspace' });
	}

	const byId = new Map<string, EngineInstall>();
	for (const f of found) {
		const id = engineId(f.root);
		const existing = byId.get(id);
		if (existing) {
			existing.association ??= f.association;
			continue;
		}
		const engine = await inspectEngine(f.root, f.origin, { association: f.association });
		if (engine) {
			byId.set(id, engine);
		}
	}

	for (const m of manual) {
		if (!m?.path) {
			continue;
		}
		const root = (await resolveEngineRoot(m.path)) ?? m.path;
		const id = engineId(root);
		const existing = byId.get(id);
		if (existing) {
			existing.removable = true;
			if (m.name?.trim()) {
				existing.name = m.name.trim();
			}
			continue;
		}
		const engine = await inspectEngine(root, 'manual', { name: m.name });
		if (engine) {
			byId.set(id, engine);
		}
	}

	return [...byId.values()].sort(compareEngines);
}

function compareEngines(a: EngineInstall, b: EngineInstall): number {
	const av = a.version;
	const bv = b.version;
	if (av && bv) {
		return bv.major - av.major || bv.minor - av.minor || bv.patch - av.patch || a.name.localeCompare(b.name);
	}
	return av ? -1 : bv ? 1 : a.name.localeCompare(b.name);
}

/** Adds `id=path` to the [Installations] section of an Install.ini, creating the section when it is missing. */
export function addInstallIniEntry(text: string, id: string, root: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text === '' ? [] : text.split(/\r?\n/);
	const section = lines.findIndex((l) => /^\[Installations\]\s*$/i.test(l.trim()));
	const entry = `${id}=${root}`;
	if (section < 0) {
		const head = lines.length > 0 && lines[lines.length - 1].trim() !== '' ? [...lines, ''] : lines;
		return [...head, '[Installations]', entry, ''].join(eol);
	}
	// Insert after the last entry of the section, before the next section or the end.
	let end = section + 1;
	while (end < lines.length && !lines[end].trim().startsWith('[')) {
		end++;
	}
	while (end > section + 1 && lines[end - 1].trim() === '') {
		end--;
	}
	lines.splice(end, 0, entry);
	return lines.join(eol);
}

/** Where source builds are registered on macOS and Linux. */
export function installIniPath(platform: NodeJS.Platform = process.platform, home: string = os.homedir()): string {
	return platform === 'darwin'
		? path.join(home, 'Library', 'Application Support', 'Epic', 'UnrealEngine', 'Install.ini')
		: path.join(home, '.config', 'Epic', 'UnrealEngine', 'Install.ini');
}

/**
 * Registers an engine folder for the current user so .uproject files can refer to it, the same way
 * UnrealVersionSelector does, and returns the new association id. On Windows that is a registry value under
 * HKCU; on macOS and Linux a line in Install.ini.
 */
export async function registerEngine(root: string): Promise<string> {
	const id = `{${randomUUID().toUpperCase()}}`;
	const value = path.resolve(root).replace(/\\/g, '/');
	if (process.platform !== 'win32') {
		const ini = installIniPath();
		let text = '';
		try {
			text = await fs.readFile(ini, 'utf8');
		} catch {
			// first registration on this machine
		}
		await fs.mkdir(path.dirname(ini), { recursive: true });
		await fs.writeFile(ini, addInstallIniEntry(text, id, value), 'utf8');
		return id;
	}
	await new Promise<void>((resolve, reject) => {
		execFile('reg', ['add', BUILDS_KEY, '/v', id, '/t', 'REG_SZ', '/d', value, '/f'], { windowsHide: true }, (error, _out, stderr) =>
			error ? reject(new Error(String(stderr || error.message).trim())) : resolve(),
		);
	});
	return id;
}