# Changelog

## 0.3.0

- Package Project: `BuildCookRun` with saved packaging profiles and cook progress.
- Package Plugin: `BuildPlugin` into a folder of its own.
- Automation tests in the Test Explorer: list, run single tests or groups, results with messages and source lines.
- Run Commandlet: Compile All Blueprints, Fix Up Redirectors, Resave Packages, Fill Derived Data Cache, or custom.
- Engine Tasks for source engines: Setup, engine project files, building the editor and tools.
- Live Coding Compile (Windows), also offered when a build is refused because Live Coding is active.
- Engines can be registered on macOS and Linux (`Install.ini`); unit tests run on Windows, macOS and Linux in CI.
- The Launch and Project cards of the dashboard can be folded away.
- Executables are started directly instead of through `cmd.exe`, lifting its command-line length limit.

## 0.2.0

- Debugging: launch the editor under a debugger, attach to a running editor, write launch.json entries.
- New C++ Class, New Module and New Plugin wizards.
- Plugins can be enabled and disabled from the dashboard; engine plugins can be added from a searchable list.
- JSON schema for `.uproject` and `.uplugin` files.
- Unreal Log view: live, filterable view of the project log.
- Specifier completion for reflection macros, and C++ snippets.
- Generate Headers: run UnrealHeaderTool without compiling.
- Build tasks now have the fixed names `Unreal: Build`, `Unreal: Rebuild` and `Unreal: Clean`.

## 0.1.0

First version.

- Engine discovery, hand-added engine directories, per-workspace active engine.
- Build, rebuild, clean, cancel and single-module builds through UnrealBuildTool, with Problems panel
  integration and progress.
- Project file generation (VS Code, Visual Studio, engine default) and `compile_commands.json`.
- Deep clean of generated folders.
- Switching a project to another engine version.
- Opening the Unreal Editor, a standalone game, or a dedicated server with a client.
- Dashboard with modules, plugins and engines; status bar items; `ueToolkit` task type.
