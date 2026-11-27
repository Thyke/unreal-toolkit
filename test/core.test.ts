// Unit tests for the vscode-free core. Run with `npm test`.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { deletePaths, findCleanGroups, isSafeToDelete } from '../src/core/clean';
import { configurationsFor, platformsFor, quoteCmdArg, spawnSpec, ubtBuildArgs, ubtClangDatabaseArgs, ubtProjectFilesArgs } from '../src/core/commands';
import { discoverEngines, editorExecutableCandidates, engineId, findEngineForAssociation, inspectEngine, parseInstallIni, parseRegQuery, resolveEngineRoot } from '../src/core/engines';
import { LineSplitter, parseBuildLine } from '../src/core/output';
import { parseBuildCs, parseTargetType, readEngineAssociation, scanProject, setEngineAssociation } from '../src/core/project';
import { runProcess } from '../src/core/runner';
import { parseJsonLenient } from '../src/core/util';

let tmp: string;
// Deliberately awkward: a space, parentheses and a non-ASCII letter in the path.
const ROOT_NAME = 'UE Toolkit (tést)';

function write(file: string, content: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function makeEngine(root: string, version: { major: number; minor: number; patch: number }, installed: boolean): void {
	write(
		path.join(root, 'Engine', 'Build', 'Build.version'),
		JSON.stringify({ MajorVersion: version.major, MinorVersion: version.minor, PatchVersion: version.patch, Changelist: 123, BranchName: '++UE5+Release-5.4' }),
	);
	if (installed) {
		write(path.join(root, 'Engine', 'Build', 'InstalledBuild.txt'), '');
	}
	mkdirSync(path.join(root, 'Engine', 'Source'), { recursive: true });
	// Stand-ins for Build.bat / Build.sh that print UnrealBuildTool-style output and fail when asked to.
	write(
		path.join(root, 'Engine', 'Build', 'BatchFiles', 'Build.bat'),
		[
			'@echo off',
			'echo ARGS: %*',
			'echo [1/2] Compile Foo.cpp',
			'echo %~dp0Foo.cpp(12,5): error C2065: "x": undeclared identifier',
			'echo [2/2] Link Game.dll',
			'if "%1"=="FailTarget" exit /b 6',
			'exit /b 0',
			'',
		].join('\r\n'),
	);
	for (const host of ['Linux', 'Mac']) {
		const sh = path.join(root, 'Engine', 'Build', 'BatchFiles', host, 'Build.sh');
		write(sh, ['#!/bin/sh', 'echo "ARGS: $*"', 'echo "[1/2] Compile Foo.cpp"', 'echo "[2/2] Link Game"', '[ "$1" = "FailTarget" ] && exit 6', 'exit 0', ''].join('\n'));
	}
}

function makeProject(dir: string): string {
	const uproject = path.join(dir, 'Game.uproject');
	write(
		uproject,
		[
			'{',
			'\t"FileVersion": 3,',
			'\t"EngineAssociation": "5.4",',
			'\t"Modules": [',
			'\t\t{ "Name": "Game", "Type": "Runtime", "LoadingPhase": "Default" },',
			'\t\t{ "Name": "GameEditor", "Type": "Editor", "LoadingPhase": "PostEngineInit" }',
			'\t],',
			'\t"Plugins": [',
			'\t\t{ "Name": "Tools", "Enabled": false },',
			'\t\t{ "Name": "Mover", "Enabled": true },',
			'\t\t{ "Name": "CommonUI", "Enabled": true },', // trailing comma on purpose
			'\t]',
			'}',
		].join('\r\n'),
	);
	write(path.join(dir, 'Source', 'Game.Target.cs'), 'public class GameTarget : TargetRules { public GameTarget(TargetInfo T) : base(T) { Type = TargetType.Game; } }');
	write(path.join(dir, 'Source', 'GameEditor.Target.cs'), 'public class GameEditorTarget : TargetRules { public GameEditorTarget(TargetInfo T) : base(T) {\n\t// Type = TargetType.Server;\n\tType = TargetType.Editor; } }');
	write(
		path.join(dir, 'Source', 'Game', 'Game.Build.cs'),
		[
			'public class Game : ModuleRules {',
			'\tpublic Game(ReadOnlyTargetRules Target) : base(Target) {',
			'\t\tPublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });',
			'\t\tPrivateDependencyModuleNames.AddRange(new string[] {',
			'\t\t\t"Slate", // "Commented",',
			'\t\t\t"SlateCore",',
			'\t\t\t"Core"',
			'\t\t});',
			'\t\t/* PrivateDependencyModuleNames.Add("Removed"); */',
			'\t\tif (Target.bBuildEditor) { PrivateDependencyModuleNames.Add("UnrealEd"); }',
			'\t}',
			'}',
		].join('\n'),
	);
	write(path.join(dir, 'Source', 'Game', 'Public', 'Game.h'), '');
	write(path.join(dir, 'Source', 'Game', 'Private', 'Game.cpp'), '');
	write(path.join(dir, 'Source', 'Game', 'Private', 'Sub', 'More.cpp'), '');
	write(path.join(dir, 'Source', 'GameEditor', 'GameEditor.Build.cs'), 'public class GameEditor : ModuleRules { }');

	// A source plugin (nested one folder down) and a binary-only plugin.
	write(
		path.join(dir, 'Plugins', 'Local', 'Tools', 'Tools.uplugin'),
		JSON.stringify({ FriendlyName: 'Dev Tools', VersionName: '1.2', Category: 'Editor', CanContainContent: true, Modules: [{ Name: 'ToolsRuntime', Type: 'Runtime', LoadingPhase: 'Default' }] }),
	);
	write(path.join(dir, 'Plugins', 'Local', 'Tools', 'Source', 'ToolsRuntime', 'ToolsRuntime.Build.cs'), 'PublicDependencyModuleNames.Add("Game");');
	mkdirSync(path.join(dir, 'Plugins', 'Local', 'Tools', 'Binaries'), { recursive: true });
	mkdirSync(path.join(dir, 'Plugins', 'Local', 'Tools', 'Intermediate'), { recursive: true });
	write(path.join(dir, 'Plugins', 'Prebuilt', 'Prebuilt.uplugin'), JSON.stringify({ FriendlyName: 'Prebuilt', EnabledByDefault: false }));
	write(path.join(dir, 'Plugins', 'Prebuilt', 'Binaries', 'Win64', 'Prebuilt.dll'), 'x');

	write(path.join(dir, 'Binaries', 'Win64', 'Game.dll'), 'binary');
	write(path.join(dir, 'Intermediate', 'Build', 'a.obj'), 'obj');
	write(path.join(dir, 'Saved', 'Logs', 'Game.log'), 'log');
	write(path.join(dir, 'Content', 'Map.umap'), 'asset');
	return uproject;
}

before(() => {
	tmp = path.join(mkdtempSync(path.join(tmpdir(), 'uetk-')), ROOT_NAME);
	makeEngine(path.join(tmp, 'UE_5.4'), { major: 5, minor: 4, patch: 4 }, true);
	makeEngine(path.join(tmp, 'UE_Source'), { major: 5, minor: 5, patch: 0 }, false);
	makeProject(path.join(tmp, 'Game'));
});

after(() => {
	rmSync(path.dirname(tmp), { recursive: true, force: true });
});

describe('engines', () => {
	it('resolves the engine root from the root, its Engine folder, or a folder inside it', async () => {
		const root = path.join(tmp, 'UE_5.4');
		assert.equal(await resolveEngineRoot(root), root);
		assert.equal(await resolveEngineRoot(path.join(root, 'Engine')), root);
		assert.equal(await resolveEngineRoot(path.join(root, 'Engine', 'Build', 'BatchFiles')), root);
		assert.equal(await resolveEngineRoot(path.join(tmp, 'Game')), undefined);
	});

	it('reads version and build kind', async () => {
		const installed = await inspectEngine(path.join(tmp, 'UE_5.4'), 'manual');
		assert.equal(installed?.versionLabel, '5.4.4');
		assert.equal(installed?.kind, 'installed');
		assert.equal(installed?.name, 'UE 5.4.4');
		assert.equal(installed?.version?.branch, '//UE5/Release-5.4');
		const source = await inspectEngine(path.join(tmp, 'UE_Source'), 'manual', { name: 'Mine' });
		assert.equal(source?.kind, 'source');
		assert.equal(source?.name, 'Mine');
		assert.equal(await inspectEngine(path.join(tmp, 'Game'), 'manual'), undefined);
	});

	it('merges hand-added engines, ignores bad paths and sorts newest first', async () => {
		const engines = await discoverEngines([
			{ name: 'Old', path: path.join(tmp, 'UE_5.4') },
			{ path: path.join(tmp, 'UE_Source', 'Engine') },
			{ name: 'Missing', path: path.join(tmp, 'Nope') },
		]);
		const mine = engines.filter((e) => e.root.startsWith(tmp));
		assert.deepEqual(mine.map((e) => e.name), ['UE 5.5.0', 'Old']);
		assert.ok(mine.every((e) => e.removable && e.origin === 'manual'));
		assert.equal(mine[0].id, engineId(path.join(tmp, 'UE_Source')));
	});

	it('parses reg query output, including non-GUID value names', () => {
		const rows = parseRegQuery(
			['', 'HKEY_CURRENT_USER\\Software\\Epic Games\\Unreal Engine\\Builds', '    5.8    REG_SZ    C:\\Users\\me\\Epic Games\\UE_5.8', '    {A1B2}    REG_SZ    D:/UE Source', ''].join('\r\n'),
		);
		assert.deepEqual(
			rows.map((r) => [r.name, r.value]),
			[
				['5.8', 'C:\\Users\\me\\Epic Games\\UE_5.8'],
				['{A1B2}', 'D:/UE Source'],
			],
		);
		assert.match(rows[0].key, /Builds$/);
	});

	it('parses Install.ini', () => {
		assert.deepEqual(parseInstallIni('[Other]\nA=1\n[Installations]\n{GUID}=/home/me/UE\n'), [{ name: '{GUID}', value: '/home/me/UE' }]);
	});

	it('matches EngineAssociation case-insensitively', async () => {
		const engine = await inspectEngine(path.join(tmp, 'UE_5.4'), 'registry', { association: '{ABC-1}' });
		assert.ok(engine);
		assert.equal(findEngineForAssociation([engine], '{abc-1}'), engine);
		assert.equal(findEngineForAssociation([engine], ''), undefined);
		assert.equal(findEngineForAssociation([engine], '5.4'), undefined);
	});

	it('picks editor executables per configuration and engine generation', () => {
		const ue5 = { root: 'C:\\UE', version: { major: 5, minor: 4, patch: 0 } };
		assert.deepEqual(editorExecutableCandidates(ue5, 'Development', 'win32').map((p) => path.win32.basename(p)), ['UnrealEditor.exe']);
		assert.deepEqual(editorExecutableCandidates(ue5, 'DebugGame', 'win32').map((p) => path.win32.basename(p)), ['UnrealEditor-Win64-DebugGame.exe', 'UnrealEditor.exe']);
		const ue4 = { root: 'C:\\UE4', version: { major: 4, minor: 27, patch: 2 } };
		assert.deepEqual(editorExecutableCandidates(ue4, 'Development', 'win32').map((p) => path.win32.basename(p)), ['UE4Editor.exe']);
		assert.match(editorExecutableCandidates(ue5, 'Development', 'darwin')[0].replace(/\\/g, '/'), /Binaries\/Mac\/UnrealEditor\.app\/Contents\/MacOS\/UnrealEditor$/);
	});
});

describe('project', () => {
	it('scans targets, modules, plugins and referenced plugins', async () => {
		const project = await scanProject(path.join(tmp, 'Game', 'Game.uproject'));
		assert.equal(project.name, 'Game');
		assert.equal(project.engineAssociation, '5.4');
		assert.equal(project.hasSource, true);
		assert.deepEqual(project.targets.map((t) => [t.name, t.type]), [
			['GameEditor', 'Editor'],
			['Game', 'Game'],
		]);

		assert.deepEqual(project.modules.map((m) => m.name), ['Game', 'GameEditor']);
		const game = project.modules[0];
		assert.deepEqual(game.publicDeps, ['Core', 'CoreUObject', 'Engine']);
		assert.deepEqual(game.privateDeps, ['Slate', 'SlateCore', 'UnrealEd']);
		assert.equal(game.type, 'Runtime');
		assert.equal(game.sourceFiles, 2);
		assert.equal(game.headerFiles, 1);
		assert.equal(project.modules[1].loadingPhase, 'PostEngineInit');

		assert.deepEqual(project.plugins.map((p) => p.name), ['Tools', 'Prebuilt']); // sorted by friendly name
		const tools = project.plugins[0];
		assert.equal(tools.friendlyName, 'Dev Tools');
		assert.equal(tools.enabled, false, 'the .uproject disables it');
		assert.equal(tools.hasSource, true);
		assert.deepEqual(tools.modules.map((m) => [m.name, m.type, m.owner]), [['ToolsRuntime', 'Runtime', 'Tools']]);
		assert.deepEqual(tools.modules[0].publicDeps, ['Game']);
		assert.equal(project.plugins[1].enabled, false, 'EnabledByDefault: false');
		assert.equal(project.plugins[1].hasSource, false);

		assert.deepEqual(project.externalPlugins, [
			{ name: 'CommonUI', enabled: true },
			{ name: 'Mover', enabled: true },
		]);
	});

	it('parses target types and ignores commented code', () => {
		assert.equal(parseTargetType('// Type = TargetType.Server;\nType = TargetType.Client;'), 'Client');
		assert.equal(parseTargetType('class X {}'), 'Game');
	});

	it('handles Build.cs variants', () => {
		const deps = parseBuildCs('PublicDependencyModuleNames.AddRange(new List<string>() { "A", "B" });\nPrivateDependencyModuleNames . Add ( "C" ) ;');
		assert.deepEqual(deps, { publicDeps: ['A', 'B'], privateDeps: ['C'] });
	});

	it('rewrites EngineAssociation without touching the rest of the file', () => {
		const text = '{\r\n\t"FileVersion": 3,\r\n\t"EngineAssociation": "5.4",\r\n\t"Category": ""\r\n}';
		const out = setEngineAssociation(text, '{GUID-1}');
		assert.equal(out, text.replace('"5.4"', '"{GUID-1}"'));
		assert.equal(readEngineAssociation(out), '{GUID-1}');
	});

	it('inserts EngineAssociation when it is missing', () => {
		const out = setEngineAssociation('{\n\t"FileVersion": 3\n}', '5.5');
		assert.deepEqual(JSON.parse(out), { EngineAssociation: '5.5', FileVersion: 3 });
		assert.deepEqual(JSON.parse(setEngineAssociation('{}', '5.5')), { EngineAssociation: '5.5' });
	});

	it('reads lenient JSON', () => {
		assert.deepEqual(parseJsonLenient('\uFEFF{ // note\n "a": "x // y", /* b */ "c": [1, 2,], }'), { a: 'x // y', c: [1, 2] });
	});
});

describe('commands', () => {
	it('offers only buildable configurations', () => {
		assert.deepEqual(configurationsFor('Editor', 'installed'), ['DebugGame', 'Development']);
		assert.deepEqual(configurationsFor('Game', 'installed'), ['DebugGame', 'Development', 'Shipping']);
		assert.deepEqual(configurationsFor('Editor', 'source'), ['Debug', 'DebugGame', 'Development']);
		assert.ok(configurationsFor('Server', 'source').includes('Test'));
	});

	it('limits editor targets to the host platform', () => {
		assert.deepEqual(platformsFor('Editor', 'Win64'), ['Win64']);
		assert.ok(platformsFor('Game', 'Win64').includes('Linux'));
	});

	it('builds UnrealBuildTool argument lists', () => {
		const sel = { target: 'GameEditor', platform: 'Win64', configuration: 'Development' };
		assert.deepEqual(ubtBuildArgs(sel, 'C:\\P\\Game.uproject'), ['GameEditor', 'Win64', 'Development', '-Project=C:\\P\\Game.uproject', '-WaitMutex']);
		assert.deepEqual(ubtBuildArgs(sel, 'p', { clean: true, module: 'Game', extra: ['-NoUBA'] }).slice(3), ['-Project=p', '-WaitMutex', '-Module=Game', '-Clean', '-NoUBA']);
		assert.deepEqual(ubtProjectFilesArgs('p', 'installed', 'vscode'), ['-ProjectFiles', '-Project=p', '-Game', '-Rocket', '-Progress', '-ProjectFileFormat=VisualStudioCode']);
		assert.deepEqual(ubtProjectFilesArgs('p', 'source', 'visualstudio'), ['-ProjectFiles', '-Project=p', '-Game', '-Engine', '-Progress', '-ProjectFileFormat=VisualStudio']);
		assert.deepEqual(ubtProjectFilesArgs('p', 'source', 'default'), ['-ProjectFiles', '-Project=p', '-Game', '-Engine', '-Progress']);
		assert.deepEqual(ubtClangDatabaseArgs(sel, 'p', 'out'), ['-Mode=GenerateClangDatabase', '-Project=p', 'GameEditor', 'Win64', 'Development', '-OutputDir=out']);
	});

	it('quotes for cmd.exe', () => {
		assert.equal(quoteCmdArg('-WaitMutex'), '-WaitMutex');
		assert.equal(quoteCmdArg('-Project=C:\\My Games\\A & B\\G.uproject'), '"-Project=C:\\My Games\\A & B\\G.uproject"');
		assert.throws(() => quoteCmdArg('a"b'));
		const spec = spawnSpec('C:\\UE 5\\Build.bat', ['Game', '-Project=C:\\My Games\\G.uproject'], 'win32', 'cmd.exe');
		assert.equal(spec.verbatim, true);
		assert.deepEqual(spec.args, ['/d', '/s', '/c', '"chcp 65001>nul & "C:\\UE 5\\Build.bat" Game "-Project=C:\\My Games\\G.uproject""']);
		assert.deepEqual(spawnSpec('/ue/Build.sh', ['a b'], 'linux'), { command: '/ue/Build.sh', args: ['a b'], verbatim: false });
	});
});

describe('output parsing', () => {
	const diag = (line: string) => {
		const parsed = parseBuildLine(line);
		assert.equal(parsed?.kind, 'diagnostic', line);
		return parsed as Extract<ReturnType<typeof parseBuildLine>, { kind: 'diagnostic' }>;
	};

	it('parses MSVC errors and warnings', () => {
		assert.deepEqual(diag(`G:\\Proj\\Source\\Game\\Foo.cpp(12,5): error C2065: 'x': undeclared identifier`), {
			kind: 'diagnostic',
			file: 'G:\\Proj\\Source\\Game\\Foo.cpp',
			line: 12,
			column: 5,
			severity: 'error',
			code: 'C2065',
			message: `'x': undeclared identifier`,
		});
		const warning = diag('C:\\Program Files (x86)\\Kit\\inc\\a.h(7): warning C4996: deprecated');
		assert.equal(warning.file, 'C:\\Program Files (x86)\\Kit\\inc\\a.h');
		assert.equal(warning.line, 7);
		assert.equal(warning.column, undefined);
		assert.equal(warning.severity, 'warning');
		assert.equal(diag('[3/9] G:\\P\\A.cpp(1): fatal error C1083: Cannot open include file').severity, 'error');
		assert.equal(diag('G:\\P\\A.h(4): note: see declaration').severity, 'info');
	});

	it('parses UnrealHeaderTool, clang, linker and UnrealBuildTool messages', () => {
		const uht = diag('G:\\P\\Source\\Game\\Foo.h(23): Error: Unknown specifier');
		assert.deepEqual([uht.file, uht.line, uht.severity, uht.code], ['G:\\P\\Source\\Game\\Foo.h', 23, 'error', undefined]);
		const clang = diag('/home/me/P/Source/Foo.cpp:12:5: error: use of undeclared identifier');
		assert.deepEqual([clang.file, clang.line, clang.column, clang.severity], ['/home/me/P/Source/Foo.cpp', 12, 5, 'error']);
		const link = diag('Foo.cpp.obj : error LNK2019: unresolved external symbol "void f(void)"');
		assert.deepEqual([link.file, link.code, link.severity], [undefined, 'LNK2019', 'error']);
		assert.match(link.message, /unresolved external symbol/);
		assert.equal(diag("ERROR: Couldn't find target rules file for target 'Nope'").file, undefined);
		assert.equal(diag('WARNING: Something is odd').severity, 'warning');
	});

	it('parses progress and leaves ordinary lines alone', () => {
		assert.deepEqual(parseBuildLine('[12/345] Compile [x64] Foo.cpp'), { kind: 'progress', current: 12, total: 345, text: 'Compile [x64] Foo.cpp' });
		assert.deepEqual(parseBuildLine("@progress 'Generating code...' 67%"), { kind: 'progress', current: 67, total: 100, text: 'Generating code...' });
		assert.equal(parseBuildLine('@progress push 5%'), undefined);
		assert.equal(parseBuildLine('Total execution time: 12.34 seconds'), undefined);
		assert.equal(parseBuildLine('Building GameEditor...'), undefined);
		assert.equal(parseBuildLine('Result: Succeeded with 0 error(s)'), undefined);
	});

	it('splits chunks into lines', () => {
		const s = new LineSplitter();
		assert.deepEqual(s.push('a\r\nb'), ['a']);
		assert.deepEqual(s.push('c\nd\n'), ['bc', 'd']);
		assert.deepEqual(s.push('tail'), []);
		assert.deepEqual(s.flush(), ['tail']);
	});
});

describe('runner', () => {
	const script = (): string => {
		const batch = path.join(tmp, 'UE_5.4', 'Engine', 'Build', 'BatchFiles');
		return process.platform === 'win32' ? path.join(batch, 'Build.bat') : path.join(batch, process.platform === 'darwin' ? 'Mac' : 'Linux', 'Build.sh');
	};
	const run = async (args: string[]): Promise<{ code: number; lines: string[] }> => {
		if (process.platform !== 'win32') {
			(await import('node:fs')).chmodSync(script(), 0o755);
		}
		const lines: string[] = [];
		const code = await runProcess({ script: script(), args, cwd: path.join(tmp, 'UE_5.4', 'Engine', 'Source'), onLine: (l) => lines.push(l) }).done;
		return { code, lines };
	};

	it('runs a script in a path with spaces and passes arguments through intact', async () => {
		const uproject = path.join(tmp, 'Game', 'Game.uproject');
		const { code, lines } = await run(ubtBuildArgs({ target: 'GameEditor', platform: 'Win64', configuration: 'Development' }, uproject));
		assert.equal(code, 0, lines.join('\n'));
		const args = lines.find((l) => l.startsWith('ARGS:')) ?? '';
		assert.ok(args.includes('GameEditor Win64 Development'), args);
		assert.ok(args.includes(`-Project=${uproject}`), `non-ASCII path must survive: ${args}`);
		assert.deepEqual(parseBuildLine(lines.find((l) => l.startsWith('[2/2]')) ?? ''), { kind: 'progress', current: 2, total: 2, text: process.platform === 'win32' ? 'Link Game.dll' : 'Link Game' });
	});

	it('reports the exit code of a failed build', async () => {
		const { code } = await run(['FailTarget', 'Win64', 'Development']);
		assert.equal(code, 6);
	});

	it('reports a script that cannot be started', async () => {
		const lines: string[] = [];
		const code = await runProcess({ script: path.join(tmp, 'missing', 'Build.bat'), args: [], cwd: tmp, onLine: (l) => lines.push(l) }).done;
		assert.notEqual(code, 0);
	});
});

describe('deep clean', () => {
	it('lists generated folders and skips plugins without source', async () => {
		const project = await scanProject(path.join(tmp, 'Game', 'Game.uproject'));
		const groups = await findCleanGroups(project);
		assert.deepEqual(groups.map((g) => g.id), ['binaries', 'intermediate', 'pluginBinaries', 'pluginIntermediate', 'saved']);
		const pluginBinaries = groups.find((g) => g.id === 'pluginBinaries');
		assert.deepEqual(pluginBinaries?.paths, [path.join(tmp, 'Game', 'Plugins', 'Local', 'Tools', 'Binaries')]);
		assert.equal(groups.find((g) => g.id === 'saved')?.recommended, false);
	});

	it('refuses to delete anything but known generated folders inside the project', async () => {
		const project = await scanProject(path.join(tmp, 'Game', 'Game.uproject'));
		assert.equal(isSafeToDelete(project, path.join(project.dir, 'Binaries')), true);
		assert.equal(isSafeToDelete(project, path.join(project.dir, 'Content')), false);
		assert.equal(isSafeToDelete(project, path.join(project.dir, 'Source')), false);
		assert.equal(isSafeToDelete(project, project.dir), false);
		assert.equal(isSafeToDelete(project, path.join(tmp, 'UE_5.4', 'Engine', 'Binaries')), false);
		assert.equal(isSafeToDelete(project, path.join(project.dir, 'Binaries', '..', '..', 'Binaries')), false);

		const failures = await deletePaths(project, [path.join(project.dir, 'Content'), path.join(project.dir, 'Binaries')]);
		assert.equal(failures.length, 1);
		assert.equal(existsSync(path.join(project.dir, 'Content', 'Map.umap')), true);
		assert.equal(existsSync(path.join(project.dir, 'Binaries')), false);
		assert.equal(existsSync(path.join(project.dir, 'Plugins', 'Prebuilt', 'Binaries', 'Win64', 'Prebuilt.dll')), true);
	});
});
