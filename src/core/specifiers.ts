// Reflection macro specifiers (UPROPERTY, UFUNCTION, …) and working out which macro the cursor is inside.

/** How a specifier takes its value: `Name`, `Name="text"`, `Name=Identifier` or `Name=(A, B)`. */
export type ValueKind = 'none' | 'string' | 'name' | 'list';

export interface Specifier {
	name: string;
	doc: string;
	value?: ValueKind;
}

export type ReflectionMacro = 'UCLASS' | 'USTRUCT' | 'UENUM' | 'UINTERFACE' | 'UPROPERTY' | 'UFUNCTION' | 'UDELEGATE' | 'UPARAM' | 'UMETA';

const s = (name: string, doc: string, value: ValueKind = 'none'): Specifier => ({ name, doc, value });
const META = s('meta', 'Metadata specifiers', 'list');
const DISPLAY_NAME = s('DisplayName', 'Name shown in the editor instead of the code name', 'string');
const TOOLTIP = s('ToolTip', 'Overrides the tooltip generated from the code comment', 'string');

export const SPECIFIERS: Record<ReflectionMacro, { main: Specifier[]; meta: Specifier[] }> = {
	UPROPERTY: {
		main: [
			s('EditAnywhere', 'Editable on archetypes and on instances'),
			s('EditDefaultsOnly', 'Editable on archetypes only'),
			s('EditInstanceOnly', 'Editable on instances only'),
			s('VisibleAnywhere', 'Visible everywhere, not editable'),
			s('VisibleDefaultsOnly', 'Visible on archetypes only, not editable'),
			s('VisibleInstanceOnly', 'Visible on instances only, not editable'),
			s('BlueprintReadOnly', 'Readable from Blueprint, not writable'),
			s('BlueprintReadWrite', 'Readable and writable from Blueprint'),
			s('BlueprintAssignable', 'Multicast delegate that Blueprint can bind to'),
			s('BlueprintCallable', 'Multicast delegate that Blueprint can broadcast'),
			s('BlueprintAuthorityOnly', 'Delegate only accepts events tagged BlueprintAuthorityOnly'),
			s('BlueprintGetter', 'Function used to read the property from Blueprint', 'name'),
			s('BlueprintSetter', 'Function used to write the property from Blueprint', 'name'),
			s('Category', 'Category in the details panel and Blueprint palette; nest with |', 'string'),
			s('Replicated', 'Replicated over the network'),
			s('ReplicatedUsing', 'Replicated, calling this function on clients when the value changes', 'name'),
			s('NotReplicated', 'Skip replication (struct members and RPC parameters)'),
			s('Transient', 'Not saved or loaded; zero-filled at load'),
			s('DuplicateTransient', 'Reset to the default value when the object is duplicated'),
			s('NonPIEDuplicateTransient', 'Reset on duplication, except when duplicating for Play In Editor'),
			s('SaveGame', 'Included when serializing with an ArIsSaveGame archive'),
			s('Config', 'Loaded from and saved to the class config (.ini) file'),
			s('GlobalConfig', 'Like Config, but cannot be overridden in subclasses'),
			s('Instanced', 'Each instance gets its own copy of the referenced object'),
			s('Export', 'Object is fully exported when the owner is copied as text'),
			s('Interp', 'Can be animated over time by Sequencer'),
			s('AdvancedDisplay', 'Shown in the advanced section of the details panel'),
			s('SimpleDisplay', 'Shown without opening the advanced section'),
			s('EditFixedSize', 'Array length cannot be changed in the editor'),
			s('NoClear', 'Object reference cannot be set to None in the editor'),
			s('NonTransactional', 'Changes are not recorded in the undo history'),
			s('AssetRegistrySearchable', 'Added to the Asset Registry as a searchable tag'),
			s('TextExportTransient', 'Not exported to text formats (copy and paste)'),
			s('SkipSerialization', 'Not serialized, but can still be exported to text'),
			s('FieldNotify', 'Generates field-notification code for the property (MVVM)'),
			s('Getter', 'Native accessor used to read the property', 'name'),
			s('Setter', 'Native accessor used to write the property', 'name'),
			META,
		],
		meta: [
			s('AllowPrivateAccess', 'Lets Blueprint access a private member', 'string'),
			s('ClampMin', 'Smallest value that can be entered', 'string'),
			s('ClampMax', 'Largest value that can be entered', 'string'),
			s('UIMin', 'Lower end of the slider', 'string'),
			s('UIMax', 'Upper end of the slider', 'string'),
			s('EditCondition', 'Expression that decides whether the property is editable', 'string'),
			s('EditConditionHides', 'Hide the property instead of disabling it when EditCondition is false'),
			s('InlineEditConditionToggle', 'Shown as a checkbox inline with the property it controls'),
			DISPLAY_NAME,
			TOOLTIP,
			s('MakeEditWidget', 'Shows a movable widget in the viewport for a transform or vector'),
			s('BindWidget', 'Must be bound to a widget of the same name in the Widget Blueprint'),
			s('BindWidgetOptional', 'May be bound to a widget of the same name in the Widget Blueprint'),
			s('BindWidgetAnim', 'Must be bound to a widget animation of the same name'),
			s('ExposeOnSpawn', 'Shown as a pin on Spawn Actor and Create Widget nodes', 'string'),
			s('AllowedClasses', 'Classes an object or soft-path property accepts', 'string'),
			s('DisallowedClasses', 'Classes an object or soft-path property rejects', 'string'),
			s('MustImplement', 'Interface a class property requires', 'string'),
			s('MetaClass', 'Base class a soft class path accepts', 'string'),
			s('AllowAbstract', 'Lets abstract classes be picked', 'string'),
			s('Bitmask', 'Integer is edited as a set of flags'),
			s('BitmaskEnum', 'Enum that names the flags of a Bitmask property', 'string'),
			s('Units', 'Unit shown and converted in the editor (cm, deg, s, …)', 'string'),
			s('ForceUnits', 'Unit shown in the editor, without conversion', 'string'),
			s('TitleProperty', 'Member used as the title of each array element', 'string'),
			s('ShowOnlyInnerProperties', 'Shows the members of a struct without the struct header'),
			s('Categories', 'Root gameplay tags the tag picker is limited to', 'string'),
			s('GetOptions', 'Function that returns the choices for a name or string dropdown', 'string'),
			s('MultiLine', 'Text box accepts several lines', 'string'),
			s('NoResetToDefault', 'Hides the reset-to-default arrow'),
			s('DisplayAfter', 'Shown directly after the named property', 'string'),
			s('DisplayPriority', 'Order within the category; lower comes first', 'string'),
			s('HideAlphaChannel', 'Hides the alpha channel of a colour'),
			s('ArrayClamp', 'Clamps an integer to the valid indices of the named array', 'string'),
			s('NoElementDuplicate', 'Array elements must be unique'),
			s('ForceInlineRow', 'Key and value of a map entry are shown on one row'),
			s('ContentDir', 'Directory path is picked with the content browser'),
			s('RelativePath', 'File path is stored relative to the engine directory'),
			s('FilePathFilter', 'File extension filter of the file picker', 'string'),
			s('Delta', 'Step of the spin box', 'string'),
			s('SliderExponent', 'How non-linear the slider is', 'string'),
			s('RowType', 'Row struct a data table row handle accepts', 'string'),
			s('RequiredAssetDataTags', 'Asset registry tags an asset must have to be listed', 'string'),
		],
	},
	UFUNCTION: {
		main: [
			s('BlueprintCallable', 'Can be called from Blueprint'),
			s('BlueprintPure', 'No side effects; a node without execution pins'),
			s('BlueprintImplementableEvent', 'Implemented in Blueprint; no native body'),
			s('BlueprintNativeEvent', 'Native _Implementation that Blueprint can override'),
			s('BlueprintAuthorityOnly', 'Only runs with network authority when called from Blueprint'),
			s('BlueprintCosmetic', 'Does not run on dedicated servers'),
			s('BlueprintGetter', 'Used as a property accessor; implies BlueprintPure'),
			s('BlueprintSetter', 'Used as a property mutator; implies BlueprintCallable'),
			s('BlueprintInternalUseOnly', 'Not exposed to users; for custom nodes'),
			s('CallInEditor', 'Adds a button to the details panel'),
			s('Category', 'Category in the Blueprint palette; nest with |', 'string'),
			s('Exec', 'Can be run from the console'),
			s('Server', 'RPC executed on the server'),
			s('Client', 'RPC executed on the owning client'),
			s('NetMulticast', 'RPC executed on the server and every client'),
			s('Reliable', 'RPC is guaranteed to arrive'),
			s('Unreliable', 'RPC may be dropped under load'),
			s('WithValidation', 'Requires a _Validate function that can reject the RPC'),
			s('SealedEvent', 'Cannot be overridden in subclasses'),
			s('CustomThunk', 'The exec thunk is written by hand'),
			s('FieldNotify', 'Generates field-notification code for the function (MVVM)'),
			META,
		],
		meta: [
			DISPLAY_NAME,
			TOOLTIP,
			s('Keywords', 'Extra words the node search matches', 'string'),
			s('CompactNodeTitle', 'Draws a compact node with this title', 'string'),
			s('WorldContext', 'Parameter filled in with the calling object', 'string'),
			s('DefaultToSelf', 'Parameter that defaults to the calling object', 'string'),
			s('HidePin', 'Parameter hidden on the node', 'string'),
			s('AdvancedDisplay', 'Parameters shown under the node’s advanced arrow', 'string'),
			s('AutoCreateRefTerm', 'Reference parameters that may be left unconnected', 'string'),
			s('ExpandEnumAsExecs', 'Enum parameter turned into execution pins', 'string'),
			s('ExpandBoolAsExecs', 'Bool parameter turned into two execution pins', 'string'),
			s('DeterminesOutputType', 'Class parameter that sets the type of the return value', 'string'),
			s('DynamicOutputParam', 'Output whose type follows DeterminesOutputType', 'string'),
			s('Latent', 'Latent action; needs LatentInfo'),
			s('LatentInfo', 'Parameter that receives the FLatentActionInfo', 'string'),
			s('BlueprintInternalUseOnly', 'Not exposed to users', 'string'),
			s('BlueprintProtected', 'Callable only from the owning class and subclasses'),
			s('DeprecatedFunction', 'Marks the function as deprecated'),
			s('DeprecationMessage', 'Text shown when a deprecated function is used', 'string'),
			s('DevelopmentOnly', 'Compiled out of Shipping builds'),
			s('UnsafeDuringActorConstruction', 'Not callable from the Construction Script'),
			s('ReturnDisplayName', 'Name of the return value pin', 'string'),
			s('CallableWithoutWorldContext', 'Usable from classes without a GetWorld implementation'),
			s('NativeMakeFunc', 'Function is the Make node of a struct'),
			s('NativeBreakFunc', 'Function is the Break node of a struct'),
			s('CommutativeAssociativeBinaryOperator', 'Node gets an Add Pin button'),
			s('ArrayParm', 'Wildcard array parameters', 'string'),
			s('ArrayTypeDependentParams', 'Parameters whose type follows the ArrayParm', 'string'),
			s('CustomStructureParam', 'Wildcard struct parameters', 'string'),
			s('MapParam', 'Wildcard map parameter', 'string'),
			s('SetParam', 'Wildcard set parameter', 'string'),
			s('BlueprintAutocast', 'Used as an automatic conversion node'),
			s('BlueprintThreadSafe', 'Callable from thread-safe Blueprint functions'),
			s('NotBlueprintThreadSafe', 'Not callable from thread-safe Blueprint functions'),
			s('ForceAsFunction', 'Blueprint event is shown as a function'),
			s('HideSelfPin', 'Hides the target pin'),
			s('CallInEditor', 'Adds a button to the details panel', 'string'),
		],
	},
	UCLASS: {
		main: [
			s('Blueprintable', 'Blueprints can derive from this class'),
			s('NotBlueprintable', 'Blueprints cannot derive from this class'),
			s('BlueprintType', 'Can be used as a variable type in Blueprint'),
			s('NotBlueprintType', 'Cannot be used as a variable type in Blueprint'),
			s('Abstract', 'Instances cannot be created or placed'),
			s('Const', 'All properties and functions are const'),
			s('Config', 'Name of the .ini file the class stores its config in', 'name'),
			s('DefaultConfig', 'Config is saved to the Default*.ini files'),
			s('PerObjectConfig', 'Config is stored per object instead of per class'),
			s('EditInlineNew', 'Instances can be created inline in the details panel'),
			s('NotEditInlineNew', 'Instances cannot be created inline'),
			s('DefaultToInstanced', 'References to this class are Instanced by default'),
			s('Transient', 'Instances are never saved'),
			s('NonTransient', 'Cancels an inherited Transient'),
			s('Placeable', 'Can be placed in a level'),
			s('NotPlaceable', 'Cannot be placed in a level'),
			s('MinimalAPI', 'Exports only the type information, not every function'),
			s('HideCategories', 'Categories hidden in the details panel', 'list'),
			s('ShowCategories', 'Cancels an inherited HideCategories', 'list'),
			s('HideFunctions', 'Functions hidden in Blueprint', 'list'),
			s('ShowFunctions', 'Cancels an inherited HideFunctions', 'list'),
			s('AutoExpandCategories', 'Categories expanded by default', 'list'),
			s('AutoCollapseCategories', 'Categories collapsed by default', 'list'),
			s('CollapseCategories', 'Properties are shown without category headers'),
			s('DontCollapseCategories', 'Cancels an inherited CollapseCategories'),
			s('ClassGroup', 'Group in the Add Component menu', 'list'),
			s('Within', 'Instances must be created inside an object of this class', 'name'),
			s('Deprecated', 'Class is deprecated; instances are not saved'),
			s('HideDropdown', 'Not listed in class pickers'),
			META,
		],
		meta: [
			s('BlueprintSpawnableComponent', 'Component can be added from the Blueprint editor'),
			DISPLAY_NAME,
			TOOLTIP,
			s('ShortTooltip', 'Short tooltip used in compact lists', 'string'),
			s('BlueprintThreadSafe', 'Functions of the class are thread safe'),
			s('ChildCanTick', 'Blueprint subclasses may tick even if this class does not'),
			s('ChildCannotTick', 'Blueprint subclasses can never tick'),
			s('IsBlueprintBase', 'Whether Blueprints may derive from the class', 'string'),
			s('RestrictedToClasses', 'Function library is only offered in these classes', 'string'),
			s('ShowWorldContextPin', 'Shows the world context pin on the class’s nodes'),
			s('DontUseGenericSpawnObject', 'Not created with the generic Create Object node'),
			s('ExposedAsyncProxy', 'Exposes the proxy object of an async action', 'name'),
			s('PrioritizeCategories', 'Categories listed first in the details panel', 'string'),
			s('ScriptName', 'Name used when exporting to scripting languages', 'string'),
		],
	},
	USTRUCT: {
		main: [
			s('BlueprintType', 'Can be used as a variable type in Blueprint'),
			s('Atomic', 'Always serialized as a single unit'),
			s('Immutable', 'Cannot change after creation; engine use only'),
			s('NoExport', 'No generated code; type information only'),
			s('BlueprintInternalUseOnly', 'Not exposed to users'),
			META,
		],
		meta: [
			DISPLAY_NAME,
			TOOLTIP,
			s('HasNativeMake', 'Function used as the Make node', 'string'),
			s('HasNativeBreak', 'Function used as the Break node', 'string'),
			s('HiddenByDefault', 'Pins of Make and Break nodes start hidden'),
			s('DisableSplitPin', 'Pin cannot be split into its members'),
			s('ScriptName', 'Name used when exporting to scripting languages', 'string'),
		],
	},
	UENUM: {
		main: [s('BlueprintType', 'Can be used as a variable type in Blueprint'), s('Flags', 'Values are bit flags'), META],
		meta: [
			s('Bitflags', 'Enum can be used with Bitmask integer properties'),
			s('UseEnumValuesAsMaskValuesInEditor', 'Values are masks, not bit indices'),
			DISPLAY_NAME,
			TOOLTIP,
			s('ScriptName', 'Name used when exporting to scripting languages', 'string'),
		],
	},
	UINTERFACE: {
		main: [
			s('MinimalAPI', 'Exports only the type information'),
			s('Blueprintable', 'Blueprints can implement the interface'),
			s('NotBlueprintable', 'Blueprints cannot implement the interface'),
			s('BlueprintType', 'Can be used as a variable type in Blueprint'),
			META,
		],
		meta: [s('CannotImplementInterfaceInBlueprint', 'Only native classes can implement the interface'), DISPLAY_NAME, TOOLTIP],
	},
	UDELEGATE: {
		main: [s('BlueprintAuthorityOnly', 'Only binds events tagged BlueprintAuthorityOnly'), s('BlueprintCallable', 'Can be broadcast from Blueprint'), META],
		meta: [DISPLAY_NAME, TOOLTIP],
	},
	UPARAM: {
		main: [s('ref', 'Pass-by-reference parameter is shown as an input pin'), DISPLAY_NAME, META],
		meta: [s('Categories', 'Root gameplay tags the tag picker is limited to', 'string'), s('AllowAbstract', 'Lets abstract classes be picked', 'string')],
	},
	UMETA: {
		main: [DISPLAY_NAME, TOOLTIP, s('Hidden', 'Value is not shown in the editor')],
		meta: [],
	},
};

export interface SpecifierContext {
	macro: ReflectionMacro;
	/** Inside the macro's `meta=( … )` list. */
	meta: boolean;
	/** Specifiers already written in this list. */
	used: string[];
}

/** Finds the unclosed `(` before the end of `text`, skipping strings and balanced groups. */
function openParenBefore(text: string, from: number): number {
	let depth = 0;
	let inString = false;
	for (let i = from; i >= 0; i--) {
		const c = text[i];
		if (c === '"' && text[i - 1] !== '\\') {
			inString = !inString;
		} else if (inString) {
			continue;
		} else if (c === ')') {
			depth++;
		} else if (c === '(') {
			if (depth === 0) {
				return i;
			}
			depth--;
		} else if (depth === 0 && (c === ';' || c === '{' || c === '}')) {
			return -1;
		}
	}
	return -1;
}

/** Splits on top-level commas, ignoring commas inside strings and parentheses. */
function topLevelParts(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let inString = false;
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"' && text[i - 1] !== '\\') {
			inString = !inString;
		} else if (!inString) {
			if (c === '(') {
				depth++;
			} else if (c === ')') {
				depth--;
			} else if (c === ',' && depth === 0) {
				parts.push(text.slice(start, i));
				start = i + 1;
			}
		}
	}
	parts.push(text.slice(start));
	return parts;
}

/**
 * Given the source text up to the cursor, says which reflection macro's specifier list the cursor is in, or
 * undefined when it is somewhere a specifier name cannot go (outside a macro, or after `=`).
 */
export function specifierContext(textBeforeCursor: string): SpecifierContext | undefined {
	const text = textBeforeCursor.slice(-4000);
	const open = openParenBefore(text, text.length - 1);
	if (open < 0) {
		return undefined;
	}
	const inside = text.slice(open + 1);
	const parts = topLevelParts(inside);
	const current = parts[parts.length - 1];
	// After `Name=` a value is being typed, not a specifier. An unclosed string means the same.
	if (current.includes('=') || (current.match(/"/g)?.length ?? 0) % 2 === 1) {
		return undefined;
	}
	const used = parts.slice(0, -1).map((p) => p.trim().split(/[\s=]/)[0]).filter(Boolean);

	const head = /(\w+)\s*(=)?\s*$/.exec(text.slice(0, open));
	if (!head) {
		return undefined;
	}
	if (head[2]) {
		if (head[1].toLowerCase() !== 'meta') {
			return undefined; // inside the value list of some other specifier, e.g. HideCategories=( … )
		}
		const outer = openParenBefore(text, open - 1);
		const macro = outer < 0 ? undefined : /(\w+)\s*$/.exec(text.slice(0, outer))?.[1];
		return macro && macro in SPECIFIERS ? { macro: macro as ReflectionMacro, meta: true, used } : undefined;
	}
	return head[1] in SPECIFIERS ? { macro: head[1] as ReflectionMacro, meta: false, used } : undefined;
}

/** Snippet text inserted for a specifier. */
export function specifierSnippet(specifier: Specifier): string {
	switch (specifier.value) {
		case 'string':
			return `${specifier.name}="$1"`;
		case 'name':
			return `${specifier.name}=$1`;
		case 'list':
			return `${specifier.name}=($1)`;
		default:
			return specifier.name;
	}
}
