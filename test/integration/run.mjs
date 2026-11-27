// Launches VS Code with the extension and a throw-away workspace, then runs suite.ts inside it.
// Usage: npm run test:integration            (downloads a VS Code build into .vscode-test on first run)
//        VSCODE_EXE="C:\...\Code.exe" npm run test:integration   (uses an installed VS Code instead)
// Windows only for now: the fake engine's build script is a batch file.
//
// With UETK_REAL_ENGINE and UETK_REAL_PROJECT set, the real-engine checks run instead: they need an installed
// Unreal Engine and a C++ project folder (without spaces in its path) that has automation tests named Mini.Math.*.
import { runTests } from '@vscode/test-electron';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'uetk-int-'));
const write = (file, content) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
};

// The engine folder has a space in its name to exercise quoting end to end. The project folder does not:
// it is passed to VS Code on the command line, and the test launcher does not quote its arguments.
const engine = join(tmp, 'Fake Engine');
const project = join(tmp, 'MyGame');
const batch = join(engine, 'Engine', 'Build', 'BatchFiles');

write(join(engine, 'Engine', 'Build', 'Build.version'), JSON.stringify({ MajorVersion: 5, MinorVersion: 3, PatchVersion: 2 }));
write(join(engine, 'Engine', 'Build', 'InstalledBuild.txt'), '');
mkdirSync(join(engine, 'Engine', 'Source'), { recursive: true });
write(join(batch, 'Foo.cpp'), '// stand-in source file the fake compiler error points at\n');
write(
	join(batch, 'Build.bat'),
	[
		'@echo off',
		'echo %*> "%~dp0last-args.txt"',
		'echo [1/2] Compile Foo.cpp',
		"echo %~dp0Foo.cpp(12,5): error C2065: 'x': undeclared identifier",
		"echo %~dp0Foo.cpp(12,5): error C2065: 'x': undeclared identifier",
		'echo [2/2] Link Game.dll',
		'if "%1"=="FailTarget" exit /b 6',
		'if "%1"=="SlowTarget" (',
		'  echo started> "%~dp0slow-started.txt"',
		'  ping -n 60 127.0.0.1 >nul',
		')',
		'exit /b 0',
		'',
	].join('\r\n'),
);

write(
	join(project, 'Game.uproject'),
	JSON.stringify({ FileVersion: 3, EngineAssociation: '5.4', Modules: [{ Name: 'Game', Type: 'Runtime', LoadingPhase: 'Default' }], Plugins: [{ Name: 'Mover', Enabled: true }] }, null, '\t'),
);
// Never started; only its presence is checked.
write(join(engine, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'), '');
write(join(project, 'Saved', 'Logs', 'Game.log'), '[2026.11.27-05.30.12:345][  0]LogInit: Display: first\r\n[2026.11.27-05.30.12:346][  0]LogGame: Error: second\r\n');
write(join(project, 'Broken.uplugin'), JSON.stringify({ FileVersion: 3, Modules: [{ Name: 'Broken', Type: 'Runtim', LoadingPhase: 'Default' }] }, null, '\t'));
write(join(project, 'Source', 'Game', 'Thing.h'), '#pragma once\n\nclass AThing\n{\n\tUPROPERTY(\n};\n');
write(join(project, 'Source', 'Game.Target.cs'), 'public class GameTarget : TargetRules { GameTarget() { Type = TargetType.Game; } }');
write(join(project, 'Source', 'GameEditor.Target.cs'), 'public class GameEditorTarget : TargetRules { GameEditorTarget() { Type = TargetType.Editor; } }');
write(join(project, 'Source', 'Game', 'Game.Build.cs'), 'PublicDependencyModuleNames.AddRange(new string[] { "Core" });');
write(join(project, 'Source', 'Game', 'Game.cpp'), '');
// A stand-in RunUAT that records how it was called.
write(join(batch, 'RunUAT.bat'), ['@echo off', 'echo %*> "%~dp0last-uat-args.txt"', 'echo LogCook: Display: Cooked packages 5 Packages Remain 5 Total 10', 'exit /b 0', ''].join('\r\n'));
write(join(project, 'Plugins', 'Gadget', 'Gadget.uplugin'), JSON.stringify({ FileVersion: 3, FriendlyName: 'Gadget', Modules: [{ Name: 'Gadget', Type: 'Runtime', LoadingPhase: 'Default' }] }, null, '\t'));
write(join(project, 'Plugins', 'Gadget', 'Source', 'Gadget', 'Gadget.Build.cs'), 'PublicDependencyModuleNames.Add("Core");');
write(
	join(project, '.vscode', 'settings.json'),
	JSON.stringify({ 'ueToolkit.packaging.profiles': [{ name: 'CI', platform: 'Win64', configuration: 'Shipping', pak: false, debugInfo: false }] }, null, '\t'),
);

const userData = join(tmp, 'user-data');
write(
	join(userData, 'User', 'settings.json'),
	JSON.stringify({
		'ueToolkit.engines': [{ name: 'Fake Engine', path: engine }],
		'security.workspace.trust.enabled': false,
		'telemetry.telemetryLevel': 'off',
		'update.mode': 'none',
		'workbench.startupEditor': 'none',
	}),
);

const real = Boolean(process.env.UETK_REAL_ENGINE && process.env.UETK_REAL_PROJECT);
const workspace = real ? process.env.UETK_REAL_PROJECT : project;
if (real) {
	// The real engine is found on its own; do not offer the fake one.
	write(join(userData, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'workbench.startupEditor': 'none' }));
}

let exitCode = 0;
try {
	await runTests({
		vscodeExecutablePath: process.env.VSCODE_EXE || undefined,
		extensionDevelopmentPath: root,
		extensionTestsPath: join(root, '.vscode-test', 'suite.cjs'),
		extensionTestsEnv: real
			? { UETK_REAL: '1', UETK_TEST_ENGINE: process.env.UETK_REAL_ENGINE, UETK_TEST_PROJECT: workspace }
			: { UETK_TEST_ENGINE: engine, UETK_TEST_PROJECT: project },
		launchArgs: [workspace, `--user-data-dir=${userData}`, `--extensions-dir=${join(tmp, 'extensions')}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
	});
} catch (error) {
	console.error(String(error));
	exitCode = 1;
} finally {
	try {
		rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
	} catch {
		// VS Code may still hold a file for a moment; the folder is in the temp directory anyway
	}
}
process.exit(exitCode);
