// Unit tests for the wizards, descriptor editing, specifier completion, log parsing and debug configurations.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ubtBuildArgs } from '../src/core/commands';
import { attachConfig, launchConfig, parseProcessJson, parsePsOutput, pickDebugger, rankProcesses, workspaceConfigs } from '../src/core/debug';
import { addDescriptorModule, addExtraModuleName, isPluginReferenced, moduleBuildsForTarget, renderPluginDescriptor, setPluginEnabled } from '../src/core/descriptor';
import { detectEncoding, levelOf, parseLogLine } from '../src/core/log';
import { LogTail } from '../src/core/logTail';
import type { TailEvent } from '../src/core/logTail';
import { findHeader, listEnginePlugins, scanProject } from '../src/core/project';
import { createClass, createModule, createPlugin } from '../src/core/scaffold';
import { SPECIFIERS, specifierContext, specifierSnippet } from '../src/core/specifiers';
import { BASE_CLASSES, classPrefix, customBaseClass, placeClass, readCopyright, renderClass, renderModule, splitClassInput, validateIdentifier } from '../src/core/templates';

let tmp: string;
const write = (file: string, content: string): void => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
};
const base = (id: string) => BASE_CLASSES.find((b) => b.id === id)!;

// A descriptor exactly as the editor writes it: tabs, CRLF, no trailing newline.
const UPROJECT = ['{', '\t"FileVersion": 3,', '\t"EngineAssociation": "5.4",', '\t"Category": "",', '\t"Modules": [', '\t\t{', '\t\t\t"Name": "Game",', '\t\t\t"Type": "Runtime",', '\t\t\t"LoadingPhase": "Default"', '\t\t}', '\t],', '\t"Plugins": [', '\t\t{', '\t\t\t"Name": "Mover",', '\t\t\t"Enabled": true,', '\t\t\t"TargetAllowList": [', '\t\t\t\t"Editor"', '\t\t\t]', '\t\t}', '\t]', '}'].join('\r\n');

before(() => {
	tmp = mkdtempSync(path.join(tmpdir(), 'uetk2-'));
});
after(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe('descriptor editing', () => {
	it('toggles a plugin and leaves the rest of an editor-written file byte for byte', () => {
		const off = setPluginEnabled(UPROJECT, 'Mover', false);
		assert.equal(off, UPROJECT.replace('"Enabled": true', '"Enabled": false'));
		assert.equal(setPluginEnabled(off, 'Mover', true), UPROJECT);
	});

	it('adds a reference for a plugin that is not listed yet', () => {
		const out = setPluginEnabled(UPROJECT, 'CommonUI', true);
		assert.ok(out.includes('\r\n'), 'keeps CRLF');
		assert.ok(!out.endsWith('\n'), 'keeps the missing trailing newline');
		assert.deepEqual(JSON.parse(out).Plugins[1], { Name: 'CommonUI', Enabled: true });
		assert.equal(isPluginReferenced(out, 'CommonUI'), true);
		assert.equal(isPluginReferenced(UPROJECT, 'CommonUI'), false);
		assert.deepEqual(JSON.parse(setPluginEnabled('{\n\t"FileVersion": 3\n}\n', 'X', false)).Plugins, [{ Name: 'X', Enabled: false }]);
	});

	it('adds a module and refuses duplicates', () => {
		const out = addDescriptorModule(UPROJECT, { Name: 'GameEditor', Type: 'Editor', LoadingPhase: 'PostEngineInit' });
		assert.deepEqual(JSON.parse(out).Modules.map((m: { Name: string }) => m.Name), ['Game', 'GameEditor']);
		assert.throws(() => addDescriptorModule(out, { Name: 'GameEditor', Type: 'Editor', LoadingPhase: 'Default' }), /already listed/);
		assert.throws(() => addDescriptorModule('[]', { Name: 'A', Type: 'Runtime', LoadingPhase: 'Default' }));
	});

	it('extends ExtraModuleNames in the styles Target.cs files use', () => {
		const multi = 'class T {\r\n\tT() {\r\n\t\tType = TargetType.Game;\r\n\t\tExtraModuleNames.AddRange( new string[] { "Game" } );\r\n\t}\r\n}';
		assert.equal(addExtraModuleName(multi, 'Tools'), multi.replace('} );\r\n', '} );\r\n\t\tExtraModuleNames.Add("Tools");\r\n'));
		const oneLine = 'class T { T() { ExtraModuleNames.Add("Game"); } }';
		assert.equal(addExtraModuleName(oneLine, 'Tools'), 'class T { T() { ExtraModuleNames.Add("Game"); ExtraModuleNames.Add("Tools"); } }');
		const two = 'ExtraModuleNames.Add("A");\nfoo();\nExtraModuleNames.Add("B");\nbar();';
		assert.equal(addExtraModuleName(two, 'C'), 'ExtraModuleNames.Add("A");\nfoo();\nExtraModuleNames.Add("B");\nExtraModuleNames.Add("C");\nbar();');
		assert.equal(addExtraModuleName(oneLine, 'Game'), oneLine, 'already listed');
		assert.equal(addExtraModuleName('class T { }', 'Tools'), undefined, 'nothing to anchor on');
	});

	it('knows which targets compile which module types', () => {
		assert.equal(moduleBuildsForTarget('Runtime', 'Game'), true);
		assert.equal(moduleBuildsForTarget('Editor', 'Game'), false);
		assert.equal(moduleBuildsForTarget('Editor', 'Editor'), true);
		assert.equal(moduleBuildsForTarget('UncookedOnly', 'Server'), false);
		assert.equal(moduleBuildsForTarget('ClientOnly', 'Server'), false);
		assert.equal(moduleBuildsForTarget('ServerOnly', 'Client'), false);
	});

	it('renders a plugin descriptor', () => {
		const code = JSON.parse(renderPluginDescriptor({ friendlyName: 'Tools', description: '', canContainContent: false, modules: [{ Name: 'Tools', Type: 'Runtime', LoadingPhase: 'Default' }] }));
		assert.equal(code.FileVersion, 3);
		assert.deepEqual(code.Modules, [{ Name: 'Tools', Type: 'Runtime', LoadingPhase: 'Default' }]);
		assert.equal('Modules' in JSON.parse(renderPluginDescriptor({ friendlyName: 'Art', description: '', canContainContent: true, modules: [] })), false);
	});
});

describe('class templates', () => {
	const spec = (id: string, extra: Partial<Parameters<typeof renderClass>[0]> = {}) =>
		renderClass({ name: 'Thing', base: base(id), moduleName: 'MyGame', headerInclude: 'Thing.h', copyright: 'Copyright Me.', exported: true, ...extra });

	it('prefixes classes by kind', () => {
		assert.equal(classPrefix(base('actor')), 'A');
		assert.equal(classPrefix(base('gameModeBase')), 'A');
		assert.equal(classPrefix(base('actorComponent')), 'U');
		assert.equal(classPrefix(base('object')), 'U');
		assert.equal(classPrefix(base('plain')), '');
		assert.equal(spec('actor').className, 'AThing');
		assert.equal(spec('interface').className, 'IThing');
		assert.equal(spec('plain').className, 'Thing');
	});

	it('writes an actor like the engine template does', () => {
		const actor = spec('actor');
		assert.ok(actor.header.startsWith('// Copyright Me.\n\n#pragma once\n\n#include "CoreMinimal.h"\n#include "GameFramework/Actor.h"\n#include "Thing.generated.h"\n'));
		assert.match(actor.header, /UCLASS\(\)\nclass MYGAME_API AThing : public AActor\n\{\n\tGENERATED_BODY\(\)/);
		assert.match(actor.header, /virtual void Tick\(float DeltaTime\) override;/);
		assert.ok(!actor.header.includes('SetupPlayerInputComponent'));
		assert.match(actor.source, /#include "Thing.h"/);
		assert.match(actor.source, /void AThing::BeginPlay\(\)\n\{\n\tSuper::BeginPlay\(\);/);
		assert.match(spec('character').header, /SetupPlayerInputComponent/);
		assert.match(spec('character').source, /Super::SetupPlayerInputComponent\(PlayerInputComponent\);/);
	});

	it('handles components, interfaces, plain and private classes', () => {
		assert.match(spec('actorComponent').header, /UCLASS\( ClassGroup=\(Custom\), meta=\(BlueprintSpawnableComponent\) \)\nclass MYGAME_API UThing : public UActorComponent/);
		const iface = spec('interface');
		assert.match(iface.header, /UINTERFACE\(MinimalAPI\)\nclass UThing : public UInterface/);
		assert.match(iface.header, /class MYGAME_API IThing\n/);
		const plain = spec('plain');
		assert.ok(!plain.header.includes('generated.h') && !plain.header.includes('UCLASS'));
		assert.match(plain.source, /Thing::~Thing\(\)/);
		const hidden = spec('object', { exported: false, headerInclude: 'Sub/Thing.h' });
		assert.match(hidden.header, /\nclass UThing : public UObject\n/);
		assert.match(hidden.source, /#include "Sub\/Thing.h"/);
	});

	it('derives from a project class', () => {
		const custom = customBaseClass('AHeroBase', 'Characters/HeroBase.h', 'MyGame');
		const hero = renderClass({ name: 'Hero', base: custom, moduleName: 'MyGame', headerInclude: 'Hero.h', copyright: 'c', exported: true });
		assert.equal(hero.className, 'AHero');
		assert.match(hero.header, /#include "Characters\/HeroBase.h"\n#include "Hero.generated.h"/);
		assert.match(hero.header, /class MYGAME_API AHero : public AHeroBase/);
		assert.equal(customBaseClass('FPlainThing', undefined).kind, 'plain');
	});

	it('places files by module layout', () => {
		const both = { hasPublic: true, hasPrivate: true };
		const m = '/p/Source/Game';
		assert.deepEqual(placeClass('/', m, both, 'public', 'AI/Tasks', 'Patrol'), {
			headerPath: '/p/Source/Game/Public/AI/Tasks/Patrol.h',
			sourcePath: '/p/Source/Game/Private/AI/Tasks/Patrol.cpp',
			headerInclude: 'AI/Tasks/Patrol.h',
			exported: true,
		});
		assert.deepEqual(placeClass('/', m, both, 'private', '', 'Secret'), { headerPath: `${m}/Private/Secret.h`, sourcePath: `${m}/Private/Secret.cpp`, headerInclude: 'Secret.h', exported: false });
		assert.deepEqual(placeClass('/', m, { hasPublic: false, hasPrivate: false }, 'public', 'Sub', 'Flat'), { headerPath: `${m}/Sub/Flat.h`, sourcePath: `${m}/Sub/Flat.cpp`, headerInclude: 'Flat.h', exported: true });
		// a folder picked in the explorer wins over the visibility choice
		assert.equal(placeClass('/', m, both, 'private', '', 'A', `${m}/Public/World`).sourcePath, `${m}/Private/World/A.cpp`);
		assert.equal(placeClass('/', m, both, 'public', '', 'B', `${m}/Private/Impl`).headerPath, `${m}/Private/Impl/B.h`);
		assert.equal(placeClass('/', m, both, 'public', '', 'C', `${m}/Tools`).headerPath, `${m}/Tools/C.h`);
		assert.equal(placeClass('\\', 'C:\\p\\Game', both, 'public', 'A/B', 'W').headerPath, 'C:\\p\\Game\\Public\\A\\B\\W.h');
		assert.equal(placeClass('\\', 'C:\\p\\Game', both, 'public', 'A/B', 'W').headerInclude, 'A/B/W.h');
	});

	it('parses class input, names and the copyright line', () => {
		assert.deepEqual(splitClassInput(' AI\\Tasks/Patrol '), { subfolder: 'AI/Tasks', name: 'Patrol' });
		assert.deepEqual(splitClassInput('Patrol'), { subfolder: '', name: 'Patrol' });
		assert.equal(validateIdentifier('Patrol2', 'class'), undefined);
		assert.ok(validateIdentifier('2Fast', 'class'));
		assert.ok(validateIdentifier('My Class', 'class'));
		assert.ok(validateIdentifier('', 'class'));
		assert.equal(readCopyright('[/Script/EngineSettings.GeneralProjectSettings]\nProjectID=1\nCopyrightNotice=Copyright Studio. All rights reserved.\n'), 'Copyright Studio. All rights reserved.');
		assert.match(readCopyright('[x]\nA=1'), /Fill out your copyright/);
		assert.match(readCopyright(undefined), /Fill out your copyright/);
	});

	it('renders modules with editor dependencies only where they belong', () => {
		const runtime = renderModule('Tools', 'Runtime', 'c');
		assert.match(runtime.buildCs, /public class Tools : ModuleRules/);
		assert.ok(!runtime.buildCs.includes('UnrealEd'));
		assert.match(runtime.source, /IMPLEMENT_MODULE\(FToolsModule, Tools\)/);
		assert.match(runtime.header, /class FToolsModule : public IModuleInterface/);
		assert.ok(renderModule('ToolsEditor', 'Editor', 'c').buildCs.includes('"UnrealEd"'));
	});
});

describe('scaffolding on disk', () => {
	const project = (): string => path.join(tmp, 'Proj');
	before(() => {
		const dir = project();
		write(path.join(dir, 'Proj.uproject'), UPROJECT.replace(/"Game"/g, '"Proj"'));
		write(path.join(dir, 'Config', 'DefaultGame.ini'), '[/Script/EngineSettings.GeneralProjectSettings]\nCopyrightNotice=(c) Test\n');
		write(path.join(dir, 'Source', 'Proj.Target.cs'), 'class ProjTarget { ProjTarget() {\n\tType = TargetType.Game;\n\tExtraModuleNames.Add("Proj");\n} }');
		write(path.join(dir, 'Source', 'ProjEditor.Target.cs'), 'class ProjEditorTarget { ProjEditorTarget() {\n\tType = TargetType.Editor;\n\tExtraModuleNames.Add("Proj");\n} }');
		write(path.join(dir, 'Source', 'Proj', 'Proj.Build.cs'), 'PublicDependencyModuleNames.AddRange(new string[] { "Core", "Engine" });');
		write(path.join(dir, 'Source', 'Proj', 'Public', 'Characters', 'HeroBase.h'), '');
		mkdirSync(path.join(dir, 'Source', 'Proj', 'Private'), { recursive: true });
	});

	it('creates a class, reports a missing dependency and refuses to overwrite', async () => {
		const info = await scanProject(path.join(project(), 'Proj.uproject'));
		const module = info.modules[0];
		const created = await createClass(info, module, { base: base('userWidget'), name: 'Hud', subfolder: 'UI', visibility: 'public' });
		assert.equal(created.className, 'UHud');
		assert.equal(created.missingDependency, 'UMG');
		assert.equal(path.relative(info.dir, created.headerPath), path.join('Source', 'Proj', 'Public', 'UI', 'Hud.h'));
		assert.equal(path.relative(info.dir, created.sourcePath), path.join('Source', 'Proj', 'Private', 'UI', 'Hud.cpp'));
		assert.match(readFileSync(created.headerPath, 'utf8'), /^\/\/ \(c\) Test/);
		assert.match(readFileSync(created.sourcePath, 'utf8'), /#include "UI\/Hud.h"/);
		assert.equal((await createClass(info, module, { base: base('actor'), name: 'Door', subfolder: '', visibility: 'public' })).missingDependency, undefined);
		await assert.rejects(createClass(info, module, { base: base('actor'), name: 'Door', subfolder: '', visibility: 'public' }), /already exists/);
		assert.equal(await findHeader([module.dir], 'HeroBase.h'), path.join(module.dir, 'Public', 'Characters', 'HeroBase.h'));
		assert.equal(await findHeader([module.dir], 'Nope.h'), undefined);
	});

	it('creates a project module and lists it only in the targets that build it', async () => {
		const info = await scanProject(path.join(project(), 'Proj.uproject'));
		const created = await createModule(info, { root: info.dir, descriptor: info.file, plugin: false }, { Name: 'ProjEditor', Type: 'Editor', LoadingPhase: 'PostEngineInit' });
		assert.deepEqual(created.skippedTargets, []);
		assert.ok(existsSync(created.buildFile));
		assert.ok(existsSync(path.join(info.dir, 'Source', 'ProjEditor', 'Private', 'ProjEditorModule.cpp')));
		assert.ok(readFileSync(path.join(info.dir, 'Source', 'ProjEditor.Target.cs'), 'utf8').includes('ExtraModuleNames.Add("ProjEditor");'));
		assert.ok(!readFileSync(path.join(info.dir, 'Source', 'Proj.Target.cs'), 'utf8').includes('ProjEditor'));
		const after = await scanProject(info.file);
		assert.deepEqual(after.modules.map((m) => [m.name, m.type]), [['Proj', 'Runtime'], ['ProjEditor', 'Editor']]);
	});

	it('creates a plugin, enables it and can add a module to it', async () => {
		const info = await scanProject(path.join(project(), 'Proj.uproject'));
		const created = await createPlugin(info, { name: 'Gadgets', moduleTypes: ['Runtime', 'Editor'], content: true });
		assert.deepEqual(created.modules.map((m) => m.Name), ['Gadgets', 'GadgetsEditor']);
		assert.ok(existsSync(path.join(info.dir, 'Plugins', 'Gadgets', 'Content')));
		let after = await scanProject(info.file);
		const plugin = after.plugins.find((p) => p.name === 'Gadgets');
		assert.equal(plugin?.enabled, true);
		assert.deepEqual(plugin?.modules.map((m) => [m.name, m.type]), [['Gadgets', 'Runtime'], ['GadgetsEditor', 'Editor']]);
		assert.equal(isPluginReferenced(readFileSync(info.file, 'utf8'), 'Gadgets'), true);

		await createModule(after, { root: plugin!.dir, descriptor: plugin!.file, plugin: true }, { Name: 'GadgetsTests', Type: 'DeveloperTool', LoadingPhase: 'Default' });
		after = await scanProject(info.file);
		assert.equal(after.plugins.find((p) => p.name === 'Gadgets')?.modules.length, 3);
		assert.ok(!readFileSync(path.join(info.dir, 'Source', 'ProjEditor.Target.cs'), 'utf8').includes('GadgetsTests'), 'plugin modules need no target entry');
		await assert.rejects(createPlugin(after, { name: 'Gadgets', moduleTypes: [], content: true }), /already exists/);
	});

	it('lists the plugins of an engine folder', async () => {
		const engine = path.join(tmp, 'Engine5');
		write(path.join(engine, 'Engine', 'Plugins', 'Runtime', 'Mover', 'Mover.uplugin'), JSON.stringify({ FriendlyName: 'Mover', Category: 'Gameplay', EnabledByDefault: false, Description: 'Movement' }));
		write(path.join(engine, 'Engine', 'Plugins', 'Experimental', 'Deep', 'Nested', 'Zeta.uplugin'), '{ "EnabledByDefault": true, }');
		const plugins = await listEnginePlugins(engine);
		assert.deepEqual(plugins.map((p) => [p.name, p.category, p.enabledByDefault]), [['Mover', 'Gameplay', false], ['Zeta', '', true]]);
	});
});

describe('specifier completion', () => {
	it('recognises the macro the cursor is in', () => {
		assert.deepEqual(specifierContext('\tUPROPERTY('), { macro: 'UPROPERTY', meta: false, used: [] });
		assert.deepEqual(specifierContext('UPROPERTY(EditAnywhere, Category = "A, B", '), { macro: 'UPROPERTY', meta: false, used: ['EditAnywhere', 'Category'] });
		assert.deepEqual(specifierContext('UFUNCTION(BlueprintCallable, meta = (DisplayName = "Do (it)", '), { macro: 'UFUNCTION', meta: true, used: ['DisplayName'] });
		assert.deepEqual(specifierContext('UCLASS(Blueprintable,\n\t\tmeta=('), { macro: 'UCLASS', meta: true, used: [] });
		assert.equal(specifierContext('UCLASS(Blue')?.macro, 'UCLASS');
		assert.equal(specifierContext('enum class E : uint8 { A UMETA(')?.macro, 'UMETA');
	});

	it('stays quiet where a specifier cannot go', () => {
		assert.equal(specifierContext('UPROPERTY(Category='), undefined, 'a value is expected');
		assert.equal(specifierContext('UPROPERTY(Category="Wea'), undefined, 'inside a string');
		assert.equal(specifierContext('UCLASS(HideCategories=('), undefined, 'value list of another specifier');
		assert.equal(specifierContext('void Foo(int A, '), undefined, 'ordinary function');
		assert.equal(specifierContext('UPROPERTY(EditAnywhere)\n\tfloat Speed = Compute('), undefined);
		assert.equal(specifierContext('UPROPERTY(EditAnywhere) int32 A; '), undefined, 'macro already closed');
		assert.equal(specifierContext('int x = 1;'), undefined);
	});

	it('has data for every macro and inserts values the right way', () => {
		for (const [macro, lists] of Object.entries(SPECIFIERS)) {
			assert.ok(lists.main.length > 0, macro);
			const names = lists.main.map((s) => s.name);
			assert.equal(new Set(names).size, names.length, `${macro} has duplicates`);
		}
		const find = (name: string) => SPECIFIERS.UPROPERTY.main.find((s) => s.name === name)!;
		assert.equal(specifierSnippet(find('EditAnywhere')), 'EditAnywhere');
		assert.equal(specifierSnippet(find('Category')), 'Category="$1"');
		assert.equal(specifierSnippet(find('ReplicatedUsing')), 'ReplicatedUsing=$1');
		assert.equal(specifierSnippet(find('meta')), 'meta=($1)');
	});
});

describe('log parsing', () => {
	it('parses stamped, unstamped and continuation lines', () => {
		const first = parseLogLine('[2026.11.27-05.30.12:345][  0]LogInit: Display: Running engine for game: Starfall');
		assert.deepEqual(first, { time: '05.30.12:345', category: 'LogInit', verbosity: 'Display', message: 'Running engine for game: Starfall' });
		assert.deepEqual(parseLogLine('[2026.11.27-05.30.12:345][123]LogCore: Plain message: with colon'), { time: '05.30.12:345', category: 'LogCore', verbosity: 'Log', message: 'Plain message: with colon' });
		assert.deepEqual(parseLogLine('LogInit: Display: Build: ++UE5+Release'), { time: '', category: 'LogInit', verbosity: 'Display', message: 'Build: ++UE5+Release' });
		const error = parseLogLine('[2026.11.27-05.30.12:345][  1]LogWindows: Error: === Critical error: ===');
		assert.equal(error.verbosity, 'Error');
		const frame = parseLogLine('UnrealEditor-Game.dll!AThing::Tick() [Thing.cpp:12]', error);
		assert.deepEqual(frame, { time: '', category: 'LogWindows', verbosity: 'Error', message: 'UnrealEditor-Game.dll!AThing::Tick() [Thing.cpp:12]' });
		assert.deepEqual(parseLogLine('Some text: not a category'), { time: '', category: '', verbosity: 'Log', message: 'Some text: not a category' });
		assert.equal(parseLogLine('[2026.11.27-05.30.12:345][  1]Cmd: stat fps').category, 'Cmd');
	});

	it('maps verbosity to filter levels and detects encodings', () => {
		assert.equal(levelOf('Fatal'), 'error');
		assert.equal(levelOf('VeryVerbose'), 'verbose');
		assert.equal(levelOf('Log'), 'log');
		assert.deepEqual(detectEncoding(Uint8Array.from([0xef, 0xbb, 0xbf, 0x4c])), { encoding: 'utf-8', bom: 3 });
		assert.deepEqual(detectEncoding(Uint8Array.from([0xff, 0xfe, 0x4c, 0x00])), { encoding: 'utf-16le', bom: 2 });
		assert.deepEqual(detectEncoding(Uint8Array.from([0x4c, 0x00, 0x6f, 0x00])), { encoding: 'utf-16le', bom: 0 });
		assert.deepEqual(detectEncoding(Uint8Array.from([0x4c, 0x6f, 0x67, 0x49])), { encoding: 'utf-8', bom: 0 });
	});
});

describe('log tail', () => {
	const collect = (file: string, options = {}) => {
		const events: TailEvent[] = [];
		const tail = new LogTail(file, (e) => events.push(e), options);
		const lines = (): string[] => events.flatMap((e) => e.lines);
		return { tail, events, lines };
	};

	it('reads an existing file, then only what is appended', async () => {
		const file = path.join(tmp, 'a.log');
		writeFileSync(file, '\uFEFFone\r\ntwo\r\npart');
		const { tail, events, lines } = collect(file);
		await tail.poll();
		assert.equal(events[0].reset, true);
		assert.deepEqual(lines(), ['one', 'two'], 'the unfinished last line waits');
		appendFileSync(file, 'ial\r\nthree\r\n');
		await tail.poll();
		assert.deepEqual(lines(), ['one', 'two', 'partial', 'three']);
		await tail.poll();
		assert.equal(lines().length, 4, 'nothing new, nothing emitted');
	});

	it('starts over when the file is replaced by a shorter one, and waits for a missing file', async () => {
		const file = path.join(tmp, 'b.log');
		const { tail, events, lines } = collect(file);
		await tail.poll();
		assert.equal(events.length, 0, 'no file yet');
		writeFileSync(file, 'old 1\nold 2\nold 3\n');
		await tail.poll();
		writeFileSync(file, 'new 1\n');
		await tail.poll();
		assert.equal(events.filter((e) => e.reset).length, 2);
		assert.deepEqual(lines(), ['old 1', 'old 2', 'old 3', 'new 1']);
	});

	it('shows only the end of a large file and reads UTF-16', async () => {
		const big = path.join(tmp, 'c.log');
		writeFileSync(big, Array.from({ length: 1000 }, (_v, i) => `line ${String(i).padStart(4, '0')}`).join('\n') + '\n');
		const first = collect(big, { initialBytes: 100, chunkBytes: 32 });
		await first.tail.poll();
		assert.equal(first.events[0].skipped, true);
		assert.deepEqual(first.lines().slice(-2), ['line 0998', 'line 0999']);
		assert.ok(first.lines().length < 12 && first.lines().every((l) => /^line \d{4}$/.test(l)), 'no partial first line');

		const wide = path.join(tmp, 'd.log');
		writeFileSync(wide, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('LogA: çok güzel\r\nLogB: ok\r\n', 'utf16le')]));
		const second = collect(wide, { chunkBytes: 7 });
		await second.tail.poll();
		assert.deepEqual(second.lines(), ['LogA: çok güzel', 'LogB: ok']);
	});
});

describe('debug configurations', () => {
	const target = { engineRoot: 'C:\\UE_5.4', installed: true, projectDir: 'D:\\Game', projectName: 'Game' };

	it('picks a debugger from the installed extensions', () => {
		assert.equal(pickDebugger('win32', { cpptools: true, codelldb: true }), 'cppvsdbg');
		assert.equal(pickDebugger('linux', { cpptools: true, codelldb: false }), 'cppdbg');
		assert.equal(pickDebugger('win32', { cpptools: false, codelldb: true }), 'lldb');
		assert.equal(pickDebugger('win32', { cpptools: false, codelldb: false }), undefined);
		assert.equal(pickDebugger('win32', { cpptools: true, codelldb: true }, 'lldb'), 'lldb');
		assert.equal(pickDebugger('win32', { cpptools: true, codelldb: false }, 'lldb'), undefined);
	});

	it('builds launch and attach configurations', () => {
		const launch = launchConfig('Editor', 'cppvsdbg', 'C:\\UE_5.4\\UnrealEditor.exe', ['D:\\Game\\Game.uproject'], target, 'win32');
		assert.equal(launch.type, 'cppvsdbg');
		assert.equal(launch.request, 'launch');
		assert.match(String(launch.visualizerFile), /Unreal\.natvis$/);
		assert.deepEqual(Object.keys(launch.sourceFileMap as object), ['D:\\build\\++UE5\\Sync', 'Z:\\UEVFS\\Root', 'Z:\\UEVFS\\Game']);
		assert.equal('sourceFileMap' in launchConfig('E', 'cppvsdbg', 'p', [], { ...target, installed: false }, 'win32'), false, 'source engines need no mapping');
		assert.equal(launchConfig('E', 'cppdbg', 'p', [], target, 'darwin').MIMode, 'lldb');
		assert.equal(launchConfig('E', 'cppdbg', 'p', [], target, 'linux').MIMode, 'gdb');
		assert.deepEqual(attachConfig('A', 'lldb', 42, 'p', target, 'linux'), { name: 'A', type: 'lldb', request: 'attach', pid: 42 });
		assert.equal(attachConfig('A', 'cppvsdbg', 42, 'p', target, 'win32').processId, 42);
	});

	it('writes workspace configurations that follow the selected engine', () => {
		const configs = workspaceConfigs('cppvsdbg', target, ['-log'], 'win32');
		assert.deepEqual(configs.map((c) => c.name), ['Unreal: Debug Editor', 'Unreal: Debug Standalone Game', 'Unreal: Attach to Process']);
		assert.equal(configs[0].program, '${command:ueToolkit.editorExecutable}');
		assert.deepEqual(configs[1].args, ['${command:ueToolkit.projectFile}', '-game', '-log']);
		assert.equal(configs[0].preLaunchTask, 'Unreal: Build');
		assert.equal(configs[0].visualizerFile, '${command:ueToolkit.engineRoot}/Engine/Extras/VisualStudioDebugging/Unreal.natvis');
		assert.equal(configs[2].processId, '${command:pickProcess}');
		assert.ok(!JSON.stringify(configs).includes('C:\\\\UE_5.4'), 'no hard-coded engine path');
	});

	it('finds editor processes', () => {
		const one = parseProcessJson('{"ProcessId":4242,"Name":"UnrealEditor.exe","CommandLine":"\\"C:\\\\UE\\\\UnrealEditor.exe\\" \\"D:\\\\Game\\\\Game.uproject\\""}');
		assert.deepEqual(one.map((p) => p.pid), [4242]);
		const many = parseProcessJson('[{"ProcessId":1,"Name":"UnrealEditor.exe","CommandLine":"x Other.uproject"},{"ProcessId":2,"Name":"UnrealEditor.exe","CommandLine":"x Game.uproject"}]');
		assert.deepEqual(rankProcesses(many, 'D:\\Game\\Game.uproject').map((p) => p.pid), [2, 1]);
		assert.deepEqual(parseProcessJson(''), []);
		assert.deepEqual(parseProcessJson('not json'), []);
		assert.deepEqual(parsePsOutput('  10 /bin/bash\n  77 /ue/Engine/Binaries/Linux/UnrealEditor /home/me/Game.uproject\n').map((p) => p.pid), [77]);
	});

	it('passes -SkipBuild for a headers-only run', () => {
		assert.deepEqual(ubtBuildArgs({ target: 'GameEditor', platform: 'Win64', configuration: 'Development' }, 'p', { headersOnly: true }), ['GameEditor', 'Win64', 'Development', '-Project=p', '-WaitMutex', '-SkipBuild']);
	});
});
