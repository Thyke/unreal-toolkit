// Source text for new classes and modules. The class layouts follow the engine's own templates
// (Engine/Content/Editor/Templates), so the result looks like what the editor's New C++ Class wizard writes.

export type ClassKind = 'actor' | 'pawn' | 'component' | 'object' | 'interface' | 'plain';

export interface BaseClass {
	id: string;
	label: string;
	description: string;
	/** Prefixed parent class name, e.g. AActor. Empty for a plain C++ class. */
	parent: string;
	/** Header of the parent class, as written in an #include. */
	include?: string;
	kind: ClassKind;
	/** Module the parent lives in when it is not one every game module already depends on. */
	module?: string;
}

export const BASE_CLASSES: BaseClass[] = [
	{ id: 'actor', label: 'Actor', description: 'An object that can be placed or spawned in the world', parent: 'AActor', include: 'GameFramework/Actor.h', kind: 'actor' },
	{ id: 'pawn', label: 'Pawn', description: 'An actor that can be possessed and receive input', parent: 'APawn', include: 'GameFramework/Pawn.h', kind: 'pawn' },
	{ id: 'character', label: 'Character', description: 'A pawn that can walk around', parent: 'ACharacter', include: 'GameFramework/Character.h', kind: 'pawn' },
	{ id: 'actorComponent', label: 'Actor Component', description: 'A reusable piece of behaviour added to actors', parent: 'UActorComponent', include: 'Components/ActorComponent.h', kind: 'component' },
	{ id: 'sceneComponent', label: 'Scene Component', description: 'A component with a transform that can be attached', parent: 'USceneComponent', include: 'Components/SceneComponent.h', kind: 'component' },
	{ id: 'object', label: 'Object', description: 'A plain UObject', parent: 'UObject', include: 'UObject/Object.h', kind: 'object' },
	{ id: 'interface', label: 'Unreal Interface', description: 'A UINTERFACE with its I-prefixed native interface', parent: 'UInterface', include: 'UObject/Interface.h', kind: 'interface' },
	{ id: 'playerController', label: 'Player Controller', description: 'Controls the pawn a human player uses', parent: 'APlayerController', include: 'GameFramework/PlayerController.h', kind: 'object' },
	{ id: 'gameModeBase', label: 'Game Mode Base', description: 'Rules of the game; exists on the server only', parent: 'AGameModeBase', include: 'GameFramework/GameModeBase.h', kind: 'object' },
	{ id: 'gameStateBase', label: 'Game State Base', description: 'Game state replicated to every client', parent: 'AGameStateBase', include: 'GameFramework/GameStateBase.h', kind: 'object' },
	{ id: 'playerState', label: 'Player State', description: 'Per-player state replicated to every client', parent: 'APlayerState', include: 'GameFramework/PlayerState.h', kind: 'object' },
	{ id: 'hud', label: 'HUD', description: 'Heads-up display actor', parent: 'AHUD', include: 'GameFramework/HUD.h', kind: 'object' },
	{ id: 'gameInstance', label: 'Game Instance', description: 'Lives for the whole run of the game', parent: 'UGameInstance', include: 'Engine/GameInstance.h', kind: 'object' },
	{ id: 'gameInstanceSubsystem', label: 'Game Instance Subsystem', description: 'Auto-created singleton tied to the game instance', parent: 'UGameInstanceSubsystem', include: 'Subsystems/GameInstanceSubsystem.h', kind: 'object' },
	{ id: 'worldSubsystem', label: 'World Subsystem', description: 'Auto-created singleton tied to a world', parent: 'UWorldSubsystem', include: 'Subsystems/WorldSubsystem.h', kind: 'object' },
	{ id: 'localPlayerSubsystem', label: 'Local Player Subsystem', description: 'Auto-created singleton tied to a local player', parent: 'ULocalPlayerSubsystem', include: 'Subsystems/LocalPlayerSubsystem.h', kind: 'object' },
	{ id: 'blueprintFunctionLibrary', label: 'Blueprint Function Library', description: 'Static functions callable from Blueprint', parent: 'UBlueprintFunctionLibrary', include: 'Kismet/BlueprintFunctionLibrary.h', kind: 'object' },
	{ id: 'dataAsset', label: 'Data Asset', description: 'An asset that holds data', parent: 'UDataAsset', include: 'Engine/DataAsset.h', kind: 'object' },
	{ id: 'primaryDataAsset', label: 'Primary Data Asset', description: 'A data asset the Asset Manager can load by id', parent: 'UPrimaryDataAsset', include: 'Engine/DataAsset.h', kind: 'object' },
	{ id: 'saveGame', label: 'Save Game', description: 'Data written to a save slot', parent: 'USaveGame', include: 'GameFramework/SaveGame.h', kind: 'object' },
	{ id: 'animInstance', label: 'Anim Instance', description: 'Native base of an Animation Blueprint', parent: 'UAnimInstance', include: 'Animation/AnimInstance.h', kind: 'object' },
	{ id: 'userWidget', label: 'User Widget', description: 'Native base of a Widget Blueprint', parent: 'UUserWidget', include: 'Blueprint/UserWidget.h', kind: 'object', module: 'UMG' },
	{ id: 'developerSettings', label: 'Developer Settings', description: 'Settings shown in Project Settings', parent: 'UDeveloperSettings', include: 'Engine/DeveloperSettings.h', kind: 'object', module: 'DeveloperSettings' },
	{ id: 'plain', label: 'None', description: 'An empty C++ class without UObject', parent: '', kind: 'plain' },
];

export const DEFAULT_COPYRIGHT = 'Fill out your copyright notice in the Description page of Project Settings.';

/** Reads CopyrightNotice from the text of Config/DefaultGame.ini. */
export function readCopyright(ini: string | undefined): string {
	const m = ini ? /^\s*CopyrightNotice\s*=\s*(.*)$/m.exec(ini) : null;
	const value = m?.[1].trim().replace(/^"(.*)"$/, '$1');
	return value || DEFAULT_COPYRIGHT;
}

/** Type prefix a class gets: A for actors, U for other UObjects, none for plain classes. */
export function classPrefix(base: Pick<BaseClass, 'parent' | 'kind'>): string {
	if (base.kind === 'plain') {
		return '';
	}
	if (base.kind === 'interface') {
		return 'U';
	}
	return /^A[A-Z]/.test(base.parent) ? 'A' : 'U';
}

export function validateIdentifier(name: string, what: string): string | undefined {
	if (!name) {
		return `Enter a ${what} name`;
	}
	if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
		return `A ${what} name starts with a letter and contains only letters, digits and underscores`;
	}
	if (name.length > 100) {
		return 'That name is too long';
	}
	return undefined;
}

export interface ClassSpec {
	/** Name without the A/U prefix; also the file name. */
	name: string;
	base: BaseClass;
	moduleName: string;
	/** How the .cpp includes the header: "Foo.h" or "Sub/Foo.h". */
	headerInclude: string;
	copyright: string;
	/** Export the class from its module (MODULE_API). Not wanted for headers in a Private folder. */
	exported: boolean;
}

export interface RenderedClass {
	className: string;
	header: string;
	source: string;
}

export function renderClass(spec: ClassSpec): RenderedClass {
	const { name, base } = spec;
	const prefix = classPrefix(base);
	const className = prefix + name;
	const api = spec.exported ? `${spec.moduleName.toUpperCase()}_API ` : '';
	const top = `// ${spec.copyright}\n\n#pragma once\n\n#include "CoreMinimal.h"\n`;
	const cppTop = `// ${spec.copyright}\n\n\n#include "${spec.headerInclude}"\n`;
	const include = base.include ? `#include "${base.include}"\n` : '';
	const generated = `#include "${name}.generated.h"\n`;

	switch (base.kind) {
		case 'plain':
			return {
				className: name,
				header: `${top}\n/**\n * \n */\nclass ${api}${name}\n{\npublic:\n\t${name}();\n\t~${name}();\n};\n`,
				source: `${cppTop}\n${name}::${name}()\n{\n}\n\n${name}::~${name}()\n{\n}\n`,
			};

		case 'interface':
			return {
				className: `I${name}`,
				header:
					`${top}${include}${generated}\n` +
					`// This class does not need to be modified.\nUINTERFACE(MinimalAPI)\nclass U${name} : public UInterface\n{\n\tGENERATED_BODY()\n};\n\n` +
					`/**\n * \n */\nclass ${api}I${name}\n{\n\tGENERATED_BODY()\n\n` +
					`\t// Add interface functions to this class. This is the class that will be inherited to implement this interface.\npublic:\n};\n`,
				source: `${cppTop}\n// Add default functionality here for any I${name} functions that are not pure virtual.\n`,
			};

		case 'actor':
		case 'pawn': {
			const input = base.kind === 'pawn';
			const what = base.id === 'character' ? 'character' : input ? 'pawn' : 'actor';
			return {
				className,
				header:
					`${top}${include}${generated}\n` +
					`UCLASS()\nclass ${api}${className} : public ${base.parent}\n{\n\tGENERATED_BODY()\n\n` +
					`public:\n\t// Sets default values for this ${what}'s properties\n\t${className}();\n\n` +
					`protected:\n\t// Called when the game starts or when spawned\n\tvirtual void BeginPlay() override;\n\n` +
					`public:\n\t// Called every frame\n\tvirtual void Tick(float DeltaTime) override;\n` +
					(input ? `\n\t// Called to bind functionality to input\n\tvirtual void SetupPlayerInputComponent(class UInputComponent* PlayerInputComponent) override;\n` : '') +
					`};\n`,
				source:
					`${cppTop}\n` +
					`// Sets default values\n${className}::${className}()\n{\n` +
					`\t// Set this ${what} to call Tick() every frame.  You can turn this off to improve performance if you don't need it.\n\tPrimaryActorTick.bCanEverTick = true;\n\n}\n\n` +
					`// Called when the game starts or when spawned\nvoid ${className}::BeginPlay()\n{\n\tSuper::BeginPlay();\n\t\n}\n\n` +
					`// Called every frame\nvoid ${className}::Tick(float DeltaTime)\n{\n\tSuper::Tick(DeltaTime);\n\n}\n` +
					(input
						? `\n// Called to bind functionality to input\nvoid ${className}::SetupPlayerInputComponent(UInputComponent* PlayerInputComponent)\n{\n\tSuper::SetupPlayerInputComponent(PlayerInputComponent);\n\n}\n`
						: ''),
			};
		}

		case 'component':
			return {
				className,
				header:
					`${top}${include}${generated}\n\n` +
					`UCLASS( ClassGroup=(Custom), meta=(BlueprintSpawnableComponent) )\nclass ${api}${className} : public ${base.parent}\n{\n\tGENERATED_BODY()\n\n` +
					`public:\n\t// Sets default values for this component's properties\n\t${className}();\n\n` +
					`protected:\n\t// Called when the game starts\n\tvirtual void BeginPlay() override;\n\n` +
					`public:\n\t// Called every frame\n\tvirtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;\n};\n`,
				source:
					`${cppTop}\n` +
					`// Sets default values for this component's properties\n${className}::${className}()\n{\n` +
					`\t// Set this component to be initialized when the game starts, and to be ticked every frame.  You can turn these features\n\t// off to improve performance if you don't need them.\n\tPrimaryComponentTick.bCanEverTick = true;\n\n\t// ...\n}\n\n\n` +
					`// Called when the game starts\nvoid ${className}::BeginPlay()\n{\n\tSuper::BeginPlay();\n\n\t// ...\n\t\n}\n\n\n` +
					`// Called every frame\nvoid ${className}::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)\n{\n\tSuper::TickComponent(DeltaTime, TickType, ThisTickFunction);\n\n\t// ...\n}\n`,
			};

		case 'object':
			return {
				className,
				header: `${top}${include}${generated}\n/**\n * \n */\nUCLASS()\nclass ${api}${className} : public ${base.parent}\n{\n\tGENERATED_BODY()\n\n};\n`,
				source: `${cppTop}\n`,
			};
	}
}

export interface ClassPlacement {
	headerPath: string;
	sourcePath: string;
	/** How the .cpp includes the header. */
	headerInclude: string;
	/** False for a header in a Private folder: the class is not visible to other modules. */
	exported: boolean;
}

/**
 * Decides where the two files of a new class go. A module with Public and Private folders gets the header in
 * Public and the source in the matching Private folder; `directory` (a folder the user picked inside the
 * module) overrides that when it points somewhere specific.
 */
export function placeClass(
	sep: string,
	moduleDir: string,
	layout: { hasPublic: boolean; hasPrivate: boolean },
	visibility: 'public' | 'private',
	subfolder: string,
	name: string,
	directory?: string,
): ClassPlacement {
	const join = (...parts: string[]): string => parts.filter(Boolean).join(sep);
	const clean = (p: string): string => p.split(/[\\/]+/).filter(Boolean).join(sep);
	let sub = clean(subfolder);

	if (directory) {
		const rel = clean(directory.slice(moduleDir.length));
		const [first, ...rest] = rel ? rel.split(sep) : [];
		const lower = (first ?? '').toLowerCase();
		if (lower === 'public' || lower === 'classes') {
			visibility = 'public';
			sub = join(rest.join(sep), sub);
		} else if (lower === 'private') {
			visibility = 'private';
			sub = join(rest.join(sep), sub);
		} else {
			// Somewhere else in the module: keep both files together in that folder.
			const dir = join(moduleDir, rel, sub);
			return { headerPath: join(dir, `${name}.h`), sourcePath: join(dir, `${name}.cpp`), headerInclude: `${name}.h`, exported: true };
		}
	}

	if (layout.hasPublic && layout.hasPrivate && visibility === 'public') {
		const include = [...(sub ? sub.split(sep) : []), `${name}.h`].join('/');
		return { headerPath: join(moduleDir, 'Public', sub, `${name}.h`), sourcePath: join(moduleDir, 'Private', sub, `${name}.cpp`), headerInclude: include, exported: true };
	}
	if (layout.hasPrivate && visibility === 'private') {
		const dir = join(moduleDir, 'Private', sub);
		return { headerPath: join(dir, `${name}.h`), sourcePath: join(dir, `${name}.cpp`), headerInclude: `${name}.h`, exported: false };
	}
	const dir = join(moduleDir, sub);
	return { headerPath: join(dir, `${name}.h`), sourcePath: join(dir, `${name}.cpp`), headerInclude: `${name}.h`, exported: true };
}

/** Splits "AI/Tasks/Patrol" into the subfolder "AI/Tasks" and the class name "Patrol". */
export function splitClassInput(input: string): { subfolder: string; name: string } {
	const parts = input.trim().split(/[\\/]+/).filter(Boolean);
	const name = parts.pop() ?? '';
	return { subfolder: parts.join('/'), name };
}

/** A class the user named by hand: the prefix says whether it is an actor, another UObject or plain C++. */
export function customBaseClass(parent: string, include: string | undefined, module?: string): BaseClass {
	const reflected = /^[AU][A-Z]/.test(parent);
	return { id: 'custom', label: parent, description: '', parent, include, kind: reflected ? 'object' : 'plain', module };
}
export interface ModuleFiles {
	buildCs: string;
	header: string;
	source: string;
}

/** A module with its rules file and an IModuleInterface implementation. */
export function renderModule(name: string, type: string, copyright: string): ModuleFiles {
	const editor = type.startsWith('Editor') || type === 'UncookedOnly';
	const privateDeps = ['CoreUObject', 'Engine', ...(editor ? ['UnrealEd'] : [])].map((d) => `"${d}"`).join(', ');
	return {
		buildCs:
			`// ${copyright}\n\nusing UnrealBuildTool;\n\npublic class ${name} : ModuleRules\n{\n\tpublic ${name}(ReadOnlyTargetRules Target) : base(Target)\n\t{\n` +
			`\t\tPCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;\n\n` +
			`\t\tPublicDependencyModuleNames.AddRange(new string[] { "Core" });\n\n` +
			`\t\tPrivateDependencyModuleNames.AddRange(new string[] { ${privateDeps} });\n\t}\n}\n`,
		header:
			`// ${copyright}\n\n#pragma once\n\n#include "Modules/ModuleManager.h"\n\n` +
			`class F${name}Module : public IModuleInterface\n{\npublic:\n\n\t/** IModuleInterface implementation */\n\tvirtual void StartupModule() override;\n\tvirtual void ShutdownModule() override;\n};\n`,
		source:
			`// ${copyright}\n\n#include "${name}Module.h"\n\n#define LOCTEXT_NAMESPACE "F${name}Module"\n\n` +
			`void F${name}Module::StartupModule()\n{\n\t// This code will execute after your module is loaded into memory; the exact timing is specified in the .uproject or .uplugin file per-module\n}\n\n` +
			`void F${name}Module::ShutdownModule()\n{\n\t// This function may be called during shutdown to clean up your module.  For modules that support dynamic reloading,\n\t// we call this function before unloading the module.\n}\n\n` +
			`#undef LOCTEXT_NAMESPACE\n\t\nIMPLEMENT_MODULE(F${name}Module, ${name})\n`,
	};
}
