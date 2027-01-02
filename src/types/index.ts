export type DocumentRole = "screen" | "design_system" | "clipboard";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface GradientStop {
  position: number;
  color: RgbaColor;
}

export interface Paint {
  paintType: string;
  visible: boolean;
  opacity: number;
  color: RgbaColor | null;
  imageHash: string | null;
  boundVariable: string | null;
  gradientStops?: GradientStop[];
  gradientTransform?: [number, number, number, number, number, number] | null;
  imageScaleMode?: string | null;
}

export interface Effect {
  effectType: string;
  visible: boolean;
  radius: number;
  offsetX: number;
  offsetY: number;
  spread: number;
  color: RgbaColor | null;
}

export interface GridTrack {
  id: string;
  kind: "FIXED" | "FLEX" | "HUG";
  value: number;
}

export interface Grid {
  columns: GridTrack[];
  rows: GridTrack[];
  columnGap: number;
  rowGap: number;
  columnAnchor?: string | null;
  rowAnchor?: string | null;
  columnSpan: number;
  rowSpan: number;
}

export interface AutoLayout {
  mode: string;
  spacing: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  primaryAlign: string;
  counterAlign: string;
  primarySizing: string;
  counterSizing: string;
  wrap: boolean;
}

export interface StyledTextSegment {
  italic?: boolean;
  start: number;
  end: number;
  fontFamily: string | null;
  fontWeight: number | null;
  fontSize: number | null;
  color: RgbaColor | null;
}

export interface SharedStyle {
  id: string;
  name: string | null;
}

export interface TextStyle {
  characters: string;
  fontFamily: string;
  fontStyle: string;
  fontWeight: number;
  fontSize: number;
  lineHeight: number | null;
  /** Multiple of the font size, when Figma saved the line height that way. */
  lineHeightRatio?: number;
  letterSpacing: number | null;
  /** Multiple of the font size, when Figma saved the letter spacing as a percentage. */
  letterSpacingRatio?: number;
  textAlign: string;
  styledSegments?: StyledTextSegment[];
  /** The shared style this text follows. Its typography is already in the other fields. */
  sharedStyle?: SharedStyle;
  /** The box follows the text, so only the typed breaks start a new line. */
  autoWidth?: boolean;
  maxLines?: number;
}

export interface NodeConstraints {
  horizontal: string;
  vertical: string;
}

export interface VectorPathData {
  data: string;
  windingRule: "nonzero" | "evenodd" | string;
  isStroke: boolean;
  strokeCap?: string | null;
  strokeJoin?: string | null;
}

export interface VectorVertex {
  x: number;
  y: number;
  strokeCap: string | null;
  strokeJoin: string | null;
  cornerRadius: number;
}

export interface VectorSegment {
  start: number;
  end: number;
  tangentStartX: number;
  tangentStartY: number;
  tangentEndX: number;
  tangentEndY: number;
}

export interface VectorRegion {
  windingRule: string;
  loops: number[][];
}

export interface VectorNetwork {
  vertices: VectorVertex[];
  segments: VectorSegment[];
  regions: VectorRegion[];
  /** Size of the layer when it was drawn. The points stay in it after the layer is scaled. */
  drawnSize?: [number, number];
}

export interface ComponentPropDef {
  id: string;
  name: string;
  propType: "VARIANT" | "BOOLEAN" | "TEXT" | "INSTANCE_SWAP" | string;
  defaultValue: unknown;
  preferredValues: string[];
}

export interface InstanceRef {
  symbolId: string | null;
  componentKey: string | null;
  /** The main component. In a set, this is the variant ("Style=Text, Icon=On"). */
  componentName: string | null;
  /** The set of the variant ("Button"). */
  setName?: string | null;
  resolution: "local" | "cross_file_ds" | "code_connect_only" | "unresolved_external" | string;
  sourceDocId: string | null;
  overrides: Record<string, unknown>;
  componentPropValues?: Record<string, unknown>;
  /** How much the scale tool of Figma enlarged the instance, when it did. */
  scaleFactor?: number;
}

export interface FigNode {
  conversions?: Record<string, { kind: string; sourcePath: string; sourceHash: string; nodeId?: string | null; variables: string[] }>;
  id: string;
  docId: string;
  name: string;
  nodeType: string;
  visible: boolean;
  locked?: boolean;
  clipsContent?: boolean;
  grid?: Grid;
  liveControl?: boolean;
  layoutPositioning?: "AUTO" | "ABSOLUTE" | string;
  opacity: number;
  rotation?: number;
  blendMode?: string;
  isMask?: boolean;
  /** Without it, the mask cuts by its transparency. */
  maskType?: "OUTLINE" | "LUMINANCE";
  constraints?: NodeConstraints | null;
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  cornerRadii: [number, number, number, number] | null;
  fills: Paint[];
  strokes: Paint[];
  strokeWeight: number;
  effects: Effect[];
  autoLayout: AutoLayout | null;
  text: TextStyle | null;
  componentKey: string | null;
  isComponentSet: boolean;
  instanceRef: InstanceRef | null;
  boundVariables: Record<string, string>;
  /**
   * What the file binds to each field, or to a paint such as `fills/0`: the ID of a variable, or raw
   * Kiwi data for a variant. `boundVariables` only has names, which repeat between collections.
   */
  variableBindings?: Record<string, unknown>;
  /** Shared color style followed by the fills. Editing the fills detaches it. */
  fillStyle?: SharedStyle;
  /** Shared color style followed by the strokes. Editing the strokes detaches it. */
  strokeStyle?: SharedStyle;
  vectorPaths?: VectorPathData[];
  vectorNetwork?: VectorNetwork | null;
  activeModeId?: string | null;
  activeModes?: Record<string, string>;
  variantProperties?: Record<string, string>;
  componentPropDefs?: ComponentPropDef[];
  componentPropRefs?: Record<string, string>;
  interactions?: PrototypeLink[];
  flowStart?: FlowStart | null;
  scrollDirection?: "NONE" | "HORIZONTAL" | "VERTICAL" | "BOTH";
  scrollBehavior?: "SCROLLS" | "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" | "STICKY_SCROLLS";
  scrollOffset?: { x: number; y: number };
  overlayPositionType?: "CENTER" | "TOP_LEFT" | "TOP_CENTER" | "TOP_RIGHT"
    | "BOTTOM_LEFT" | "BOTTOM_CENTER" | "BOTTOM_RIGHT" | "MANUAL";
  overlayBackgroundInteraction?: "NONE" | "CLOSE_ON_CLICK_OUTSIDE";
  overlayBackgroundAppearance?: {
    backgroundType?: "NONE" | "SOLID_COLOR";
    backgroundColor?: RgbaColor;
  };
  /** Only in pages. */
  presentation?: Presentation;
  /** Only when the ellipse is a ring, a slice or an open arc. Angles in radians, clockwise from the right side. */
  arc?: EllipseArc;
  /** Flip inside the box of the layer, applied before the rotation. */
  mirror?: "HORIZONTAL" | "VERTICAL";
  children: FigNode[];
}

export interface EllipseArc {
  start: number;
  end: number;
  /** Size of the hole in relation to the ellipse, from 0 to 1. */
  innerRadius: number;
}

/** How the file asks to present the screens of a page. Rust leaves out devices without a usable size. */
export interface Presentation {
  device?: {
    type: "PRESET" | "CUSTOM" | "PRESENTATION" | string;
    preset?: string;
    /** Size as saved. The rotation is not applied to it. */
    width: number;
    height: number;
    rotation?: "NONE" | "CCW_90" | string;
  };
  background?: RgbaColor;
  /** Where files from before the flows start. */
  startScreenId?: string;
}

/** Mirrors `figma/prototype.rs`. */
export interface PrototypeLink {
  /** Empty for a new link and for one read from the fields of older files. Rust assigns the ID when it is saved. */
  id: string;
  trigger: string;
  action: "NAVIGATE" | "BACK" | string;
  destinationId: string | null;
  transition: string;
  durationMs: number;
  easing: string;
  /** Wait of an `AFTER_TIMEOUT` link. */
  timeoutMs?: number | null;
  /** JavaScript key codes of an `ON_KEY_DOWN` link, modifiers included. Rust reads them from `source`. */
  keyCodes?: number[];
  inherited?: boolean;
  /** Kiwi interaction, always up to date with the fields above. Change only what the person edits, so no field is lost. */
  source?: unknown;
}

export interface FlowStart {
  name: string;
  description?: string;
  position?: string;
}

export interface VariableMode {
  modeId: string;
  name: string;
}

export interface VariableCollection {
  id: string;
  name: string;
  defaultModeId: string;
  modes: VariableMode[];
}

export interface ComponentCatalogEntry {
  docId: string;
  docName: string;
  nodeId: string;
  name: string;
  componentKey: string | null;
  isComponentSet: boolean;
  width: number;
  height: number;
  description: string | null;
  variantProperties: string[];
}

export type ColorFormula =
  | { kind: "alpha"; base: string; percent: number }
  | { kind: "mix"; base: string; other: string; percent: number }
  | { kind: "alias"; base: string };

export interface RawFigmaVariable {
  colorFormulas?: Record<string, ColorFormula>;
  id: string;
  docId: string;
  name: string;
  collectionId?: string;
  collectionName: string;
  valueType: string;
  value: unknown;
  modeValues: Record<string, unknown>;
  aliasTarget?: string | null;
  /** Mode ID -> ID of the variable that gives the value there. */
  aliasIds?: Record<string, string>;
}

export interface RawFigmaStyle {
  id: string;
  docId: string;
  name: string;
  styleType: "FILL" | "TEXT" | string;
  value: unknown;
}

export interface ParsedFigDocument {
  id: string;
  name: string;
  filePath: string | null;
  role: DocumentRole;
  figmaVersion: number;
  magic: string;
  nodeCount: number;
  pages: FigNode[];
  internalSets?: FigNode[];
  components: ComponentCatalogEntry[];
  variables: RawFigmaVariable[];
  styles?: RawFigmaStyle[];
  variableCollections?: VariableCollection[];
  /** Instances shown without layers because the file has more of them than the editor opens. */
  closedInstances?: number;
  images: Record<string, string>;
  thumbnailDataUri: string | null;
}

export interface PropMapping {
  figmaProp: string;
  codeProp: string;
  propType: string;
  fixedValue: string | null;
  defaultValue: string | null;
}

export interface CodeConnectEntry {
  id: string;
  figmaComponentKey: string | null;
  figmaNamePattern: string;
  componentName: string;
  importPath: string;
  exportType: "named" | "default" | string;
  storybookId?: string | null;
  propMappings: PropMapping[];
  slots: string[];
  notes: string | null;
  source: "manual" | "auto_discovered" | "agent_suggested" | string;
}

export interface CodeConnectRegistry {
  version: string;
  framework: string;
  styling: string;
  entries: CodeConnectEntry[];
}

export interface MatchedCodeConnect {
  entryId: string;
  componentName: string;
  importPath: string;
  exportType: string;
  resolvedProps: Record<string, string>;
  exampleUsage: string;
}

export interface DesignIRNode {
  id: string;
  name: string;
  kind: string;
  layoutClasses: string[];
  width: number;
  height: number;
  background: string | null;
  backgroundToken: string | null;
  border: string | null;
  cornerRadius: number | null;
  text: string | null;
  typography: string | null;
  shape?: string;
  codeConnect: MatchedCodeConnect | null;
  instanceResolution: string | null;
  componentKey: string | null;
  children: DesignIRNode[];
}

export interface UnmappedComponentReport {
  nodeId: string;
  figmaName: string;
  variant?: string | null;
  componentKey: string | null;
  resolution: string;
  suggestedKind?: "obra_custom" | "shadcn_registry_item" | string | null;
  suggestedItem?: string | null;
}

export interface TokenDriftFinding {
  nodeId: string;
  nodeName: string;
  property: string;
  rawValue: string;
  suggestedToken: string | null;
  suggestedValue: string | null;
  severity: string;
}

export interface DesignSystemAudit {
  frameId: string;
  frameName: string;
  totalNodes: number;
  totalInstances: number;
  mappedInstances: number;
  unmappedInstances: number;
  /** Icons and logos, which stay out of the coverage. */
  iconInstances?: number;
  /** `null` when the frame has no component to link. */
  coveragePercent: number | null;
  unmappedComponents: UnmappedComponentReport[];
  boundTokensCount: number;
  hardcodedValuesCount: number;
  driftFindings: TokenDriftFinding[];
}

export interface DesignIRDocument {
  frameId: string;
  frameName: string;
  root: DesignIRNode;
  audit: DesignSystemAudit;
  usedImports: string[];
  fonts?: { family: string; weights: number[]; texts: number; missing: boolean }[];
  llmMarkdown: string;
  /** Parts to implement one at a time, only when the description is too long for one request. */
  sections?: { id: string; name: string; width: number; height: number; layers: number }[];
}

export type TokenSourceKind =
  | "figma_variable"
  | "figma_style"
  | "inferred_layer"
  | "profile"
  | "repo"
  | string;

export interface DesignToken {
  id: string;
  name: string;
  cssVar: string;
  collection: string;
  tokenType: string;
  value: string;
  sourceDoc: string;
  sourceDocId?: string | null;
  collectionId?: string | null;
  rawValueType?: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN" | string | null;
  sourceKind?: TokenSourceKind;
  modeValues?: Record<string, string>;
  aliasOf?: string | null;
  mappedCodeToken?: string | null;
  usageHint?: string | null;
  /** Seen in a screen of the open documents. */
  inUse?: boolean;
}

export interface ObservedLayerToken {
  kind: "color" | "typography" | "radius" | "spacing" | string;
  value: string;
  count: number;
  roles: string[];
  sampleLayers: string[];
  suggestedCssVar: string;
}

/** A screen of an imported design and the page that it can become. Mirrors `design_start.rs`. */
export interface DesignScreen {
  docId: string;
  nodeId: string;
  name: string;
  /** Address after `#`, such as `/sign-in`. */
  path: string;
  file: string;
}

export interface DesignLook {
  light: boolean;
  colors: Record<string, string>;
  css: string;
  /** How many colors changed to be legible. */
  adjusted: number;
}

export interface DesignPlan {
  screens: DesignScreen[];
  look: DesignLook | null;
}

export interface DesignStarted {
  workspace: WorkspaceSnapshot;
  screens: DesignScreen[];
}

export interface TokenExportBundle {
  tokens: DesignToken[];
  observedTokens?: ObservedLayerToken[];
  dtcgJson: string;
  cssVariables: string;
  tailwindTheme: string;
  shadcnCss?: string;
}

export interface ThemeSample {
  metrics: ThemeMetrics;
  styleTokens: Record<string, string>;
  lightTokens: Record<string, string>;
  darkTokens: Record<string, string>;
}

export interface SavedThemeValues extends Omit<ThemeSample, "styleTokens"> {
  style: string;
  shadow: number | null;
  iconLibrary: string | null;
}

export interface ThemeFavorite {
  origin: "braid" | "shadcn" | "saved";
  id: string;
}

export interface SavedThemeCatalog {
  version: 1;
  revision: string;
  temporary: boolean;
  themes: { id: string; name: string; values: SavedThemeValues }[];
  favorites: ThemeFavorite[];
}

export type SavedThemeOperation =
  | { type: "saveCopy"; name: string; values: SavedThemeValues }
  | { type: "rename"; id: string; name: string }
  | ({ type: "favorite"; value: boolean } & ThemeFavorite)
  | { type: "delete"; id: string };

export interface ThemeSuggestion extends ThemeSample {
  style: string;
  baseColor: string;
  accentTheme: string;
  lightOverrides: Record<string, string>;
  darkOverrides: Record<string, string>;
}

export interface OfficialThemePreset extends ThemeSample {
  id: string;
  name: string;
  source: string;
  code: string;
  values: ThemeImportResult;
}

/** Designer edits from the selected frame. Tarefas only reaches a Design System library. */
export type ThemeScope = "frame" | "library";

export interface ThemeContext extends ThemeSample {
  scope: ThemeScope;
  officialPresets: OfficialThemePreset[];
  styleMetrics: Record<string, ThemeMetrics>;
  gallery: ThemeSuggestion[];
  docId: string | null;
  frameId: string | null;
  targetDocId: string | null;
  targetName: string | null;
  themeCollectionId: string | null;
  styleCollectionId: string | null;
  themeModeId: string | null;
  styleModeId: string | null;
  mixedModes: boolean;
  colorMode: string;
  style: string;
  radius: string;
  font: string | null;
  shadow: number | null;
  detectedShadcn: DetectedShadcnConfig | null;
  base: "radix" | "base";
  /** There is a repository. */
  canSync: boolean;
  /** The repository was read and can receive the theme as it is. */
  codeSyncReady: boolean;
  sourceRevision: string;
}

export interface ThemeMetrics {
  radiusControl: number;
  radiusCard: number;
  radiusBadge: number;
  spacingControlX: number;
  spacingControlY: number;
  spacingCard: number;
  spacingGap: number;
  sizeControlSm: number;
  sizeControlMd: number;
  sizeControlLg: number;
  fontSans: string;
}

export type DensityMetric = Extract<keyof ThemeMetrics, `spacing${string}` | `sizeControl${string}`>;
export type MetricOverrides = Partial<Record<DensityMetric, number>>;

export type ThemeImportKind = "preset" | "css";

export interface ThemeImportResult {
  sourceVersion: string | null;
  font: string | null;
  radiusSource: "style" | null;
  style: string | null;
  baseColor: string | null;
  accentTheme: string | null;
  radius: string | null;
  iconLibrary: string | null;
  base: "radix" | "base" | null;
  lightCss: Record<string, string>;
  darkCss: Record<string, string>;
  ignored: string[];
  incompatible: string[];
}

export interface ShadcnThemeInput {
  scope?: ThemeScope;
  saved?: SavedThemeValues;
  metricOverrides?: MetricOverrides;
  radiusSource?: "current" | "style" | "custom";
  sourceRevision?: string;
  docId?: string | null;
  frameId?: string | null;
  edits?: string[];
  siteMode?: "dark" | "light";
  font?: string;
  shadow?: number;
  css?: string | null;
  presetText?: string | null;
  style?: string | null;
  baseColor?: string | null;
  accentTheme?: string | null;
  radius?: string | null;
  iconLibrary?: string | null;
  base?: string | null;
  activeColorMode?: "light" | "dark" | null;
  syncToCode?: boolean;
}

export interface ThemeChange {
  docId: string;
  docName: string;
  collectionId: string;
  modeId: string;
  variableId: string | null;
  frameId: string | null;
  frameName: string | null;
  mode: string;
  token: string;
  before: string | null;
  after: string;
  conversion: string | null;
  derived: boolean;
}

export interface ThemeContrastPair {
  mode: "light" | "dark";
  foreground: string;
  background: string;
  ratio: number;
  minimum: number;
  grade: "fail" | "AA" | "AAA" | "pass";
  suggestion: { color: string; ratio: number } | null;
}

export interface ShadcnThemePreview {
  shadow: number | null;
  cssDeclarations: string;
  codeReview: {
    compatible: boolean;
    warnings: string[];
    files: { path: string; kind: "create" | "update"; changes: string[] }[];
  } | null;
  metrics: ThemeMetrics;
  changes: ThemeChange[];
  affectedFrames: { docId: string; docName: string; frameId: string; frameName: string }[];
  profileChanges: ThemeChange[];
  reviewId: string;
  requiresReview: boolean;
  warnings: string[];
  styleTokens: Record<string, string>;
  lightCss: Record<string, string>;
  darkCss: Record<string, string>;
  style: string;
  iconLibrary: string | null;
  base: string | null;
  radius: string | null;
  lightTokens: Record<string, string>;
  darkTokens: Record<string, string>;
  contrastPairs: ThemeContrastPair[];
  contrastWarnings: string[];
  baseMismatchWarning: string | null;
  ignoredTokens: string[];
}

export interface AttachShadcnLibraryResult {
  workspace: WorkspaceSnapshot;
  /** Where the theme of the library came from. `null` when a library was already open. */
  theme: "project" | "default" | "existing" | null;
  /** Variables of the project that were not understood and kept the default. */
  skipped: string[];
}

/** Why a theme did not save a file: it changed on disk, already had changes of the person, has no
 *  file in the project or could not be written. */
export type PendingReason = "changedOnDisk" | "unsaved" | "noFile" | "notWritten";

export interface ApplyShadcnThemeResult {
  workspace: WorkspaceSnapshot;
  preview: ShadcnThemePreview;
  syncedFiles: string[];
  savedDocuments: string[];
  pendingDocuments: { name: string; reason: PendingReason }[];
}

export interface TokenMappingEntry {
  id: string;
  figmaTokenName: string;
  figmaCollection: string | null;
  tokenType: string;
  codeToken: string;
  usageHint: string | null;
  modeValues: Record<string, string>;
  source: "manual" | "auto_discovered" | "agent_suggested" | "inferred_layer" | string;
  notes: string | null;
}

export interface DesignSystemTokenConfig {
  format: "tailwind-v4" | "shadcn-css-vars" | "css-vars" | "dtcg-json" | "custom" | string;
  targetFiles: string[];
  cssPrefix: string | null;
  modeStrategy: "class-dark" | "data-theme" | "media" | "none" | string;
  mappings: TokenMappingEntry[];
  notes: string | null;
}

export interface TokenProposalMapping {
  figmaTokenName: string;
  figmaCollection: string | null;
  tokenType: string;
  codeToken: string;
  usageHint: string | null;
  modeValues: Record<string, string>;
  action: "map_existing" | "create_in_code" | "update_value";
  reason: string | null;
  inferredFromLayers: boolean;
}

export interface TokenBaseline {
  format: string;
  targetFiles: string[];
  tokens: {
    figmaTokenName: string;
    figmaCollection: string | null;
    tokenType: string;
    modeValues: Record<string, string>;
    /** The link found in the project. Null when there is none or when a person already saved one. */
    codeToken: string | null;
    usageHint: string | null;
    /** The project declares another value for the link. */
    differs: boolean;
    inferredFromLayers: boolean;
  }[];
}

export interface TokenProposal {
  summary: string | null;
  format: string;
  targetFiles: string[];
  cssPrefix: string | null;
  modeStrategy: string;
  notes: string | null;
  mappings: TokenProposalMapping[];
  plannedCodeChanges: string[];
  warnings: string[];
}

export type TypographyKey = "fontFamily" | "fontSize" | "fontWeight" | "lineHeight" | "letterSpacing";
export type MetricKey = TypographyKey | "rowGap" | "columnGap"
  | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft"
  | "borderTopLeftRadius" | "borderTopRightRadius" | "borderBottomRightRadius" | "borderBottomLeftRadius";
export type MetricKind = TypographyKey | "spacing" | "radius";
export type MetricValues = Partial<Record<MetricKey, string | null>>;
export type StyleChannel = "background" | "text" | "border" | MetricKey;

export interface ComponentStylePlan {
  revision: string;
  filePath: string;
  tokens: string[];
  metricTokens: Record<string, MetricKind>;
  edits: {
    channel: StyleChannel;
    metric?: {
      kind: MetricKind;
      affects: MetricKey[];
      template: string;
      slot: number;
      numeric: boolean;
      prefix: string | null;
    } | null;
    property: string;
    tag: string;
    before: string;
    line: number;
  }[];
}

export interface ComponentStyleChange {
  componentId: string;
  revision: string;
  edits: { edit: number; token: string }[];
}

export interface RepoTokenEntry {
  name: string;
  value: string;
  tokenType: string;
  filePath: string;
  mode: string;
}

export interface RepoTokensScan {
  matches?: TokenMatch[];
  repoPath: string;
  detectedFormat: string;
  detectedModeStrategy: string;
  targetFiles: string[];
  cssPrefix: string | null;
  repoTokens: RepoTokenEntry[];
  suggestedMappings: TokenMappingEntry[];
  warnings: string[];
}

export interface UpdateDsTokenConfigInput {
  tokenConfig: DesignSystemTokenConfig;
  referenceTokens?: DesignToken[] | null;
}

export interface ComponentPropSpec {
  name: string;
  propType: string;
  required: boolean;
  options: string[];
  defaultValue: string | null;
}

export interface ScannedComponent {
  id: string;
  name: string;
  filePath: string;
  importPath: string;
  exportType: string;
  description: string | null;
  props: ComponentPropSpec[];
  sourcePreview: string;
}

export type ComponentLibrary = "radix" | "base" | "aria";

export interface ComponentLibraries {
  declared: ComponentLibrary[];
  byFile: Record<string, ComponentLibrary[]>;
}

export interface ExportFacts {
  react: boolean;
  publicEntry: boolean;
  consumerCount: number;
  componentAlias?: string;
  role: "control" | "part" | "page" | "section" | "provider" | "unknown";
  parentId: string | null;
  revision: string;
}

export type ExportKey = string;
export type LibraryChoice = "include" | "hide";

export type LibraryItem = ShadcnItem & { parts?: string[]; destinations?: string[] };

export interface ExampleOffer {
  components: string[];
  revision: string;
  items: string[];
}

export interface LibraryExample {
  light: string;
  dark: string;
  usage?: boolean;
}

export interface PreviewOffer {
  id: string;
  revision: string;
  dependencies: string[];
  choices: import("../lib/componentLibrary").LocalGroup[];
  base: "radix" | "base";
  themeMode: "project" | "registry";
}

export interface RegistrySession {
  sessionId: string;
  revision: string;
}

export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SourceIndex {
  source: string;
  items: LibraryItem[];
  updatedAt: number;
  stale: boolean;
}

export interface LibraryState {
  configRevision: string;
  sources: SourceIndex[];
  scope: string;
  choices: Record<ExportKey, LibraryChoice>;
  installs: Record<ExportKey, string>;
}

export interface ComponentCatalog {
  discovery?: { partial: boolean; byId: Record<string, ExportFacts> };
  localComponents: ScannedComponent[];
  libraries?: ComponentLibraries;
}

export type WorkbenchPreviewStatus =
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "error";

export interface WorkbenchPreviewLogLine {
  id: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
}

export interface WorkbenchPreviewPlan {
  repoPath: string;
  projectRootRelative: string;
  frameworkLabel: string;
  viteConfigFile: string | null;
  entryHtmlFile: string;
  displayCommand: string;
  dependenciesInstalled: boolean;
  revision: string;
  trusted: boolean;
  /** False when the Vite configuration cannot be checked, so every start asks again. */
  approvalLasts: boolean;
  warnings: string[];
}

export interface WorkbenchPreviewSnapshot {
  repoPath: string | null;
  status: WorkbenchPreviewStatus;
  baseUrl: string | null;
  port: number | null;
  token: string | null;
  error: string | null;
  unsupportedReason: string | null;
  plan: WorkbenchPreviewPlan | null;
  logs: WorkbenchPreviewLogLine[];
}

export type AgentProvider = "devin" | "claude_code" | "codex" | "custom";

export type AgentPermissionMode = "manual" | "edit" | "smart" | "bypass";

export interface DetectedAgent {
  provider: Exclude<AgentProvider, "custom">;
  adapterPath: string | null;
  cliPath: string | null;
  /** Without `adapterPath`, for the agents whose adapter Braid installs when the person saves. */
  install: "done" | "pending" | "needs_node" | null;
}

export interface AgentDiagnosticReport {
  executable: boolean;
  directories: string[];
  login: boolean | null;
  acp: boolean;
  version: string | null;
  mcpTools: number | null;
  needsInstall: boolean;
}

export interface AcpHarnessConfig {
  readonly devinSandboxEnv?: boolean;
  provider?: AgentProvider;
  binary: string;
  args: string[];
  permissionMode?: AgentPermissionMode;
  model: string | null;
  agentType: string | null;
  useMockAgent: boolean;
  env: Record<string, string>;
}

export interface AcpConfigUpdate {
  config: AcpHarnessConfig;
  detectedAgents: DetectedAgent[];
  reconnect: boolean;
  resetPreview: boolean;
}

export interface AcpSetting {
  id: string;
  name: string;
  category: string | null;
  current: string;
  choices: {
    value: string;
    name: string;
    group: string | null;
    description: string | null;
    supportsImages: boolean | null;
  }[];
  optionType?: "select" | "boolean";
}

export interface AgentInventory {
  provider: AgentProvider;
  skills: { name: string; provider: string | null; triggers: string[] }[] | null;
  servers: { name: string; transport: string | null; enabled: boolean | null }[] | null;
}

/** What Devin finds in one file, skill or folder of the repository. */
export interface DevinFinding {
  path: string;
  /** In a folder above the opened one. */
  above: boolean;
  servers: number;
  hooks: number;
  plugins: number;
  allowsCommands: boolean;
  /** Why the counts say less than what is there. */
  note: "link" | "large" | "unread" | "unknown" | "other" | null;
}

/** What the repository makes a local Devin run as soon as it connects. */
export interface DevinRepository {
  findings: DevinFinding[];
  hash: string;
  /** Without it, an approval is only for the connection that receives the hash. */
  remembered: boolean;
}

export interface AcpSessionInfo {
  connected: boolean;
  sessionId: string | null;
  agentName: string | null;
  agentVersion: string | null;
  protocolVersion: number | null;
  cwd: string;
  isMock: boolean;
  mcpAttached: boolean;
  mcpLive: boolean;
  devtoolsAttached: boolean;
  /** Plugins, skills and MCP servers that this session received: `<package>/<kind>:<name>@<digits>`. */
  sent: string[];
  /** MCP servers that did not start, as they would be in `sent`. */
  failed: string[];
  /** MCP names left out before startup because Node.js was unavailable. */
  missingNode?: string[];
  /** Takes what the person writes during a request. */
  steering?: boolean;
  /** The conversation goes on where the agent left it. */
  resumed?: boolean;
  /** To go on with this session later. Absent when the agent cannot. */
  resumeKey?: string | null;
  details: {
    options: AcpSetting[];
    /** `sent` marks a skill that Braid sent. */
    commands: { name: string; category: string | null; description?: string | null; sent?: boolean }[] | null;
    plugins: { name: string; version: string | null; skills: string[] }[] | null;
    capabilities: string[];
    mcpTools: string[];
    usage: { used: number; size: number } | null;
    /** How much of the account is used, when the agent tells. */
    quota?: { label: string | null; meters: QuotaMeter[] }[] | null;
  };
}

export interface QuotaMeter {
  label: string | null;
  usedPercent: number | null;
  remaining: number | null;
  unit: string | null;
  resetsAt: string | null;
  status: string | null;
}

/** What opens the session of a saved conversation again. */
export interface SavedSession {
  id: string;
  key: string;
}

export interface QuestionField {
  key: string;
  title: string | null;
  description: string | null;
  kind: "text" | "number" | "integer" | "boolean" | "one" | "many";
  options: { value: string; title: string; description: string | null }[];
  required: boolean;
  /** Goes with the answer to the field before it, or takes its place. */
  note: boolean;
  secret: boolean;
}

export type QuestionAnswer = Record<string, string | number | boolean | string[]>;

export interface PromptImage {
  mimeType: string;
  /** In base64. */
  data: string;
}

export interface AcpConfigOptionUpdate {
  session: AcpSessionInfo;
  config: AcpHarnessConfig | null;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export type AcpUiEvent =
  | { eventType: "connected"; info: AcpSessionInfo }
  | { eventType: "session_changed"; info: AcpSessionInfo }
  /** The connection waits for the adapter of the agent, which can take minutes. */
  | { eventType: "installing_adapter" }
  | { eventType: "adapter_installed" }
  | {
      eventType: "session_update";
      session_id: string;
      update_type: string;
      text: string | null;
      tool_call_id: string | null;
      tool_title: string | null;
      tool_status: string | null;
      raw: Record<string, unknown>;
    }
  | {
      eventType: "permission_request";
      request_id: string;
      session_id: string;
      tool_call_id: string | null;
      title: string;
      description: string | null;
      full_command?: string | null;
      full_function?: string | null;
      options: PermissionOption[];
    }
  | { eventType: "question"; request_id: string; session_id: string; message: string; fields: QuestionField[] }
  /** The agent does not wait anymore for the answer to a permission or a question. */
  | { eventType: "request_withdrawn"; request_id: string }
  | { eventType: "file_written"; path: string; bytes: number }
  | { eventType: "turn_completed"; session_id: string; stop_reason: string }
  | { eventType: "raw_wire_log"; direction: string; payload: string }
  | { eventType: "disconnected"; reason: string }
  | { eventType: "error"; message: string };

export type DesignSystemSpec =
  | "proprietary-ds"
  | "shadcn-registry"
  | "npm-package"
  | "local-custom"
  | string;
export type PrimitiveEngine =
  | "proprietary"
  | "radix-ui"
  | "base-ui"
  | "react-aria"
  | "native"
  | string;

export interface DetectedShadcnConfig {
  style: string | null;
  uiAlias: string;
  componentsAlias?: string | null;
  utilsAlias: string | null;
  tailwindCss?: string | null;
  cssVariables?: boolean | null;
  registries: string[];
  base: "base" | "radix" | "aria" | null;
  iconLibrary: string | null;
  rtl: boolean | null;
  tsx: boolean | null;
  rsc: boolean | null;
}

export interface ShadcnRegistry {
  name: string;
  description: string;
  homepage: string | null;
  items: number | null;
  unavailable: boolean;
  featured: boolean;
}

export interface ShadcnItem {
  id: string;
  kind: string;
  description: string;
}

export interface ShadcnSearchPage {
  items: ShadcnItem[];
  total: number;
  next: number | null;
  failed: string[];
}

export interface ShadcnItemDetail {
  id: string;
  title: string;
  description: string;
  /** What the registry asks the person to do, as plain text. */
  docs: string;
  files: { path: string; content: string }[];
  dependencies: string[];
  registryDependencies: string[];
  /** Empty when the item does not say. */
  bases: ("base" | "radix" | "aria")[];
}

/** Packages that the project's current install approval does not cover. */
export interface PendingInstall {
  command: string;
  revision: string;
}

export interface ShadcnAddPlan {
  command: string;
  files: { path: string; action: "create" | "overwrite" | "skip" }[];
  dependencies: string[];
  other: string[];
  /** Style sheets of the items that the main one of the project does not import. */
  unimportedStyles: string[];
  pendingInstall: PendingInstall | null;
  revision: string;
}

export interface ShadcnAddOutcome {
  workspace: WorkspaceSnapshot;
  created: string[];
  replaced: string[];
  kept: string[];
  partial: boolean;
  warning: string | null;
}

export interface OwnRegistry {
  name: string | null;
  homepage: string | null;
  items: { name: string; kind: string }[];
  problems: string[];
  built: boolean;
}

export interface ShadcnProject {
  package: string;
  initCommand: string;
  buildCommand: string;
  initBlocked: string | null;
  pendingInstall: PendingInstall | null;
  registry: OwnRegistry | null;
}

export interface MarketplacePreview {
  source: string;
  skills: string[];
  servers: string[];
  /** Only the compatible ones. */
  plugins: string[];
  /** What was not read of the source, and why. */
  problem: string | null;
}

/** A source that an update could not read, or not all of it. The last catalog of that part is still there. */
export interface UnavailableSource {
  source: string;
  reason: string;
}

/** A plugin of a source. It is only installed after `reviewPackage`, so it is apart from `MarketplaceItem`. */
export interface MarketplacePlugin {
  name: string;
  source: string;
  version: string | null;
  summary: string;
  docs: string;
  /** Why it can never be installed as it is. */
  blocked: string | null;
}

export interface MarketplaceItem {
  id: string;
  source: string;
  version: string;
  summary: string;
  /** npm package of an MCP server, with its exact version. */
  package: string | null;
  docs: string;
  /** Security reports, of what the app offers. */
  audit: string | null;
  warning: string | null;
  active: boolean;
  server: boolean;
  /** Approved in this scope, with its files saved in the app data. */
  pinned: boolean;
}

export interface Market {
  sourceLimit: number;
  sources: { id: string; name: string; enabled: boolean; custom: boolean }[];
  items: MarketplaceItem[];
  plugins: MarketplacePlugin[];
  /** The file with the sources that the person added cannot be read, and the next change starts another one. */
  damaged: boolean;
}

/** Where an approval goes: the open project, or the default of a Design System on this computer. */
export type SetupScope = { kind: "project" } | { kind: "default"; key: string };

export type SetupItemKind = "skill" | "mcp" | "command" | "agent" | "hook";

/** `review`: not approved on this computer, or changed since then. `unsent`: the project does not follow the default yet. */
export type SetupItemState = "on" | "off" | "review" | "unsent" | "needsKey";

export interface SetupItem {
  id: string;
  kind: SetupItemKind;
  name: string;
  summary: string;
  /** What runs, without the values of variables and headers. */
  detail: string | null;
  /** An MCP that runs in another computer. */
  remote: boolean;
  warnings: string[];
  state: SetupItemState;
  /** Names of what an MCP asks for, also when it has a default value for one of them. */
  variables: string[];
  /** The ones that have a key in the vault of the system, never with the value. In a review, the ones that the update
   *  keeps: a server that changed asks again. */
  savedKeys: string[];
  /** Why Braid does not keep a key for this MCP, in the place of the field. */
  keyRefusal: string | null;
}

export interface SetupPackage {
  key: string;
  kind: "plugin" | "skill" | "mcp";
  name: string;
  summary: string;
  /** Empty when nobody approved it here, or when the address can be private. */
  source: string;
  version: string;
  docs: string | null;
  /** It comes with the app. */
  builtin: boolean;
  /** Name in the list of `source`, to review it again. Only for a plugin of a marketplace. */
  entry: string | null;
  /** `false` when it is not approved here. It can still show what the default has. */
  known: boolean;
  /** Of the files. An approval is only for the ones that the person saw. Empty when only the name is known. */
  digest: string;
  /** What counts is the approval of the default, also in a project. Its keys are given in **Configurações**: a project
   *  cannot change them. */
  inDefault: boolean;
  /** The person added it, and not a marketplace. Nothing tells whether there is another version. */
  byHand: boolean;
  items: SetupItem[];
  /** What the package has and no agent receives. */
  unsupported: string[];
}

/** What the person adds without a marketplace. A variable and a header are only a name: the value is given later, with
 *  `setServerKey`. */
export type CustomInput =
  /** `package` can have an exact version, as in `name@1.2.3`. */
  | { kind: "npm"; package: string; args: string[]; variables: string[] }
  | { kind: "remote"; name: string; url: string; headers: string[] }
  /** An empty `path` is the root. */
  | { kind: "skill" | "plugin"; repository: string; path: string };

/** The error of `reviewPackage` or `reviewCustom`. `field` is the one of `CustomInput` that has to change, when it is one of them. */
export interface CustomRefusal {
  retry?: boolean;
  field: string | null;
  message: string;
}

/** What a plugin of a marketplace has, before it is installed or updated. Everything in it that comes from an author is
 *  plain text. The files wait in the backend, and only `token` goes back.
 *
 *  Who made the commit is not known: GitHub answers with the commits of forks under the address of the original
 *  repository. The screen must not say that somebody published it. */
export interface PackageReview {
  /** Installs this content once, in the same scope. Another review of the plugin ends it, and so does another project,
   *  profile or agent, or a change of what the agent uses. After an error it is still good, unless the error asks for
   *  another review. */
  token: string;
  /** `items` has the commands as they run, and `state` is how each one would start. */
  package: SetupPackage;
  /** The other name that the plugin has in the marketplace. */
  listedAs: string | null;
  /** `owner/name` of where the files come from. It may not be `package.source`. Neither is there for a server that the
   *  person added. */
  repository: string | null;
  commit: string | null;
  /** The plugin is already approved in this scope, in this version or in another. */
  update: boolean;
  /** Ids of the items that come checked. One in `taken` does not, and neither does one that needs a key and
   *  has `keyRefusal`. */
  on: string[];
  /** What the update has that the approved version does not. `null` in the first approval, and with `update` when the
   *  approved files were lost: then nobody can tell what changed. */
  changes: PackageChanges | null;
  /** Where the approved version came from, when it is not `repository`. */
  previousRepository: string | null;
  /** What was on, and the new version does not have. */
  removed: { kind: SetupItemKind; name: string }[];
  /** `receives` has the ids of the items that each agent can take. */
  agents: { name: string; receives: string[] }[];
  /** Hooks and servers that need another item on, which is the one in `with`. */
  depends: { id: string; with: string }[];
  /** Servers with the name of one that is on. Turning `id` on turns off the one of the package named `with`. */
  taken: { id: string; with: string }[];
  /** Folders that are not in the package, because they are of other plugins of the marketplace. */
  leftOut: string[];
}

/** Without items and files, and without `previousRepository`, nothing in the package changed. */
export interface PackageChanges {
  /** Items of every kind. An item with another name is new, and comes checked even if the old one was off. */
  items: { id: string; change: "new" | "edited"; previous?: string }[];
  /** Files that no item above explains, at most 100. A hook or a server may use one without citing it. The ones of an
   *  item in `removed` are here too. The entry of the marketplace has a name instead of a path. */
  files: { path: string; change: "new" | "edited" | "removed" }[];
  /** How many of those files there are. */
  total: number;
}

export interface PackageUpdates {
  /** `version` is the one that the marketplace says, or a commit. */
  updates: { key: string; version: string }[];
  /** Nobody knows whether these have an update. */
  unchecked: { key: string; reason: string }[];
}

/** An item that the screen said would be on: `<package>/<item>`, with the digest of its package. */
export interface SeenItem {
  id: string;
  digest: string;
}

/** Something that the repository would give to an agent opened outside Braid. */
export interface RepositoryItem {
  /** Key controls only for an included MCP whose reviewed hash still matches. */
  server: SetupItem | null;
  id: string;
  kind: "skill" | "mcp" | "hook" | "instructions";
  name: string;
  path: string;
  detail: string;
  /** An MCP that runs in another computer. */
  remote: boolean;
  /** Of the content on the screen. Send it back to include the item. */
  hash: string;
  /** Why it can never be included as it is. */
  blocked: string | null;
  /** Ids of the other instructions that have all of this one. */
  within: string[];
  state: "included" | "excluded" | "review";
}

/** What the person had on the screen. Going back to the default and answering `defaultUpdate` send it back, because
 *  another project or profile can have the same default. */
export interface ShownProject {
  /** `targetRepoPath` of the workspace on the screen, and not what the backend has open now. */
  project: string;
  profile: string;
}

export interface AgentSetup {
  /** Id of the active profile, for `ShownProject`. */
  profile: string;
  /** Name of the Design System that has the default. */
  designSystem: string;
  defaultKey: string;
  connected: boolean;
  customized: boolean;
  dismissed: boolean;
  /** Braid's own MCP server, only in Tarefas. */
  braid: boolean;
  /** What is wrong with the app data of the project or of the default, which then shows nothing as approved. */
  notice: string | null;
  /** What connecting would turn on now. Also has something in a connected project, when a choice came with the
   *  repository. `from` is the name of the package. */
  connects: (SeenItem & { kind: SetupItemKind; name: string; from: string })[];
  packages: SetupPackage[];
  repository: RepositoryItem[];
  market: Market;
  /** Only in a customized project whose default changed since then, or since the person last refused it. `digest` goes
   *  back with the answer. What it changes is in `returnChanges`. */
  defaultUpdate: { digest: string } | null;
  /** A package that this version of the app brings in another version, which is not used before the person accepts it.
   *  It is about the default, also in a project. `key` is the one of the package. */
  builtinUpdate: { key: string; version: string } | null;
}

/** A default that can be edited, also without a project. The name can come from the repository. */
export interface ToolkitDefault {
  key: string;
  name: string;
}

export interface DeliveryEntry {
  /** The same as in `AcpSessionInfo.sent`. */
  id: string;
  kind: string;
  name: string;
  from: string;
  /** Why it stays out. `null` for what goes. */
  reason: string | null;
}

/** What the next session of Tarefas receives. */
export interface Delivery {
  agent: string;
  /** Something of the person or of the repository can still reach this agent. */
  partial: boolean;
  sent: DeliveryEntry[];
  left: DeliveryEntry[];
}

export interface DesignSystemProfile {
  id: string;
  name: string;
  description: string;
  brandColor: string;
  spec: DesignSystemSpec;
  registryUrl: string | null;
  packageScope: string;
  utilsImport: string | null;
  primitives: PrimitiveEngine;
  framework: string;
  styling: string;
  promptGuidelines: string;
  isBuiltin: boolean;
  codeConnect: CodeConnectRegistry;
  referenceTokens: DesignToken[];
  tokenConfig?: DesignSystemTokenConfig;
  catalogComponents: ScannedComponent[];
}

export interface CreateDesignSystemInput {
  name: string;
  description: string;
  brandColor: string;
  spec: DesignSystemSpec;
  registryUrl: string | null;
  packageScope: string;
  utilsImport: string | null;
  primitives: PrimitiveEngine;
  styling: string;
  promptGuidelines: string;
  cloneFromId: string | null;
}

export interface UpdateDesignSystemInput {
  id: string;
  name: string;
  description: string;
  brandColor: string;
  spec: DesignSystemSpec;
  registryUrl: string | null;
  packageScope: string;
  utilsImport: string | null;
  primitives: PrimitiveEngine;
  styling: string;
  promptGuidelines: string;
}

export interface ImportRegistryResponse {
  workspace: WorkspaceSnapshot;
  importedCount: number;
  detectedBases: ComponentLibrary[];
}

export interface HistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undoCount: number;
  redoCount: number;
  dirty: boolean;
  lastAiNodeIds: string[];
}

export interface NodePositionDelta {
  nodeId: string;
  x: number;
  y: number;
  absolute?: boolean;
}

export interface CreateNodeSpec {
  name?: string | null;
  nodeType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius?: number;
  fills?: Paint[] | null;
  strokes?: Paint[] | null;
  strokeWeight?: number | null;
  effects?: Effect[] | null;
  autoLayout?: AutoLayout | null;
  text?: TextStyle | null;
  clipsContent?: boolean | null;
  grid?: Grid;
  liveControl?: boolean;
  layoutPositioning?: string | null;
  componentKey?: string | null;
  instanceRef?: InstanceRef | null;
  boundVariables?: Record<string, string> | null;
}

export interface TextPatch {
  characters?: string;
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: number;
  fontSize?: number;
  lineHeight?: number;
  letterSpacing?: number;
  textAlign?: string;
}

export interface NodePatch {
  name?: string;
  visible?: boolean;
  locked?: boolean;
  clipsContent?: boolean;
  grid?: Grid;
  liveControl?: boolean;
  layoutPositioning?: string;
  opacity?: number;
  rotation?: number;
  blendMode?: string;
  isMask?: boolean;
  activeModeId?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  cornerRadius?: number;
  cornerRadii?: [number, number, number, number];
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  effects?: Effect[];
  autoLayout?: AutoLayout;
  clearAutoLayout?: boolean;
  text?: TextPatch;
  boundVariables?: Record<string, string>;
  interactions?: PrototypeLink[];
  flowStart?: FlowStart;
  clearFlowStart?: boolean;
  scrollDirection?: FigNode["scrollDirection"];
  scrollBehavior?: FigNode["scrollBehavior"];
  overlayPositionType?: FigNode["overlayPositionType"];
  overlayBackgroundInteraction?: FigNode["overlayBackgroundInteraction"];
  /** Replaces the whole background. Send back the fields that stay the same. */
  overlayBackgroundAppearance?: FigNode["overlayBackgroundAppearance"];
}

export interface VariableUpdate {
  collectionName: string;
  variableName: string;
  valueType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN" | string;
  modeValues: Record<string, unknown>;
}

export type EditorOp =
  | { op: "create_node"; parentId: string; index?: number | null; spec: CreateNodeSpec }
  | { op: "update_node"; nodeId: string; patch: NodePatch }
  | { op: "move_nodes"; moves: NodePositionDelta[] }
  | { op: "resize_node"; nodeId: string; x: number; y: number; width: number; height: number }
  | { op: "delete_nodes"; nodeIds: string[] }
  | { op: "duplicate_nodes"; nodeIds: string[]; offsetX?: number | null; offsetY?: number | null }
  | { op: "reparent_node"; nodeId: string; newParentId: string; index?: number | null }
  | { op: "group_nodes"; nodeIds: string[]; name?: string | null }
  | { op: "ungroup_node"; nodeId: string }
  | { op: "toggle_auto_layout"; nodeId: string; enabled: boolean; direction?: string | null }
  | { op: "bind_fill_token"; nodeId: string; tokenName?: string | null; color?: RgbaColor | null }
  | {
      op: "insert_ds_component";
      parentId: string;
      componentName: string;
      figmaName: string;
      componentKey?: string | null;
      x: number;
      y: number;
      width?: number | null;
      height?: number | null;
      primaryHex?: string | null;
      labelText?: string | null;
      tokenName?: string | null;
    }
  | { op: "create_page"; name: string }
  | { op: "rename_page"; pageId: string; name: string }
  | { op: "create_component"; nodeId: string; name?: string | null }
  | { op: "create_component_set"; nodeId: string; name?: string | null }
  | { op: "add_variant_to_set"; setId: string; variantProps: Record<string, string> }
  | { op: "detach_instance"; nodeId: string }
  | { op: "set_variable_mode"; nodeId: string; modeId: string }
  | { op: "set_collection_mode"; nodeId: string; collectionId: string; modeId: string }
  | { op: "update_document_variables"; updates: VariableUpdate[]; createMissing?: boolean }
  | { op: "set_instance_property"; nodeId: string; propName: string; value: unknown };

export interface VariantOptionSummary {
  symbolId: string;
  name: string;
  componentKey: string | null;
  properties: Record<string, string>;
}

export interface ComponentSetInfo {
  setId: string;
  setName: string;
  docId: string;
  /** Name of its page. Absent in the hidden library of the file. */
  page?: string;
  properties: Record<string, string[]>;
  propDefs?: ComponentPropDef[];
  variants: VariantOptionSummary[];
}

export interface ExportAssetResult {
  path: string;
  format: string;
  bytesWritten: number;
}

export interface TransactionRequest {
  docId: string;
  label: string;
  source?: "user" | "ai_mcp" | "system";
  coalesceKey?: string | null;
  ops: EditorOp[];
}

export interface ApplyOpsOutcome {
  createdNodeIds: string[];
  mutatedNodeIds: string[];
  deletedNodeIds: string[];
  primarySelectedId: string | null;
}

export interface TransactionResponse {
  outcome: ApplyOpsOutcome;
  history: HistoryStatus;
}

export interface EditorDispatchResult {
  workspace: WorkspaceSnapshot;
  transaction: TransactionResponse;
}

export interface SaveFigResult {
  path: string;
  bytesWritten: number;
  roundtripPreserved: boolean;
}

export interface SaveFigResponse {
  /** `null` when nothing was written: the file changed on disk, and the person has to choose. */
  result: SaveFigResult | null;
  workspace: WorkspaceSnapshot;
  warning: string | null;
}

export interface FigmaClipboardExport {
  html: string;
  plainText: string;
  nodeCount: number;
}

export interface WorkspaceVariableCollection {
  docId: string;
  docName: string;
  id: string;
  name: string;
  defaultModeId: string;
  modes: VariableMode[];
  variableCount: number;
}

export interface WorkspaceSnapshot {
  documents: ParsedFigDocument[];
  history?: Record<string, HistoryStatus>;
  componentSets?: ComponentSetInfo[];
  availableModes?: VariableMode[];
  variableCollections?: WorkspaceVariableCollection[];
  targetRepoPath: string | null;
  /** The task whose copy is the open folder. */
  task: OpenTask | null;
  isBraidApp?: boolean;
  activeDesignSystemId: string;
  designSystems: DesignSystemProfile[];
  detectedShadcn: DetectedShadcnConfig | null;
  codeConnect: CodeConnectRegistry;
  componentCatalog: ComponentCatalog;
  acpConfig: AcpHarnessConfig;
  detectedAgents: DetectedAgent[];
}

export type StudioTab = "canvas" | "code";
export type CanvasPage = "canvas" | "prototype" | "tokens" | "links";

export interface ProjectSkill {
  id: string;
  title: string;
  reason: string;
  instruction: string;
  enabled: boolean;
  runs: number;
  source: "feedback" | "audit";
  lastSeen: string;
}

export type VisualIssue = "layout" | "color" | "typography";

export type AgentMode = "design" | "presentation" | "code";

export type AgentTaskKind = "general" | "design_diff" | "multi_pass" | "tokens_suggest" | "tokens_configure";

/** What a request of Tarefas brings of the prototype: the attached layer or its whole file. */
export type PrototypeReach = "selection" | "file";

export interface ChatTarget {
  docId: string;
  nodeId: string;
  name: string;
}

export interface ChatTool {
  id: string;
  title: string;
  status: string;
}

export interface ChatPlanEntry {
  content: string;
  status: string;
}

export interface ChatTurn {
  sentAt?: number;
  id: string;
  mode: AgentMode;
  request: string;
  steers?: string[];
  images?: number | null;
  taskKind?: AgentTaskKind | null;
  target: ChatTarget | null;
  mock: boolean;
  response: string;
  tools: ChatTool[];
  files: string[];
  plan: ChatPlanEntry[];
  result?: AgentResult;
  error?: string;
}

export interface ChatThread {
  id: string;
  mode: AgentMode;
  title: string;
  createdAt: string;
  updatedAt: string;
  taskKind?: AgentTaskKind | null;
  session?: SavedSession | null;
  turns: ChatTurn[];
}

export interface ChatSummary {
  id: string;
  mode: AgentMode;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  lastPreview: string;
  targetName?: string | null;
  taskKind?: AgentTaskKind | null;
}

export interface VisualReport {
  width: number;
  height: number;
  total: number;
  above16: number;
  pctAbove16: number;
  maeRgb: number;
  regionsTruncated: boolean;
  regions: {
    id: string; name: string; x: number; y: number; width: number; height: number;
    above16: number; pctAbove16: number;
    sample?: { x: number; y: number; expected: string; actual: string };
  }[];
}

export interface VisualComparison {
  initial?: VisualReport | null;
  reference: string;
  comparisonImage?: string;
  final: VisualReport;
  checks: number;
  measurements: number[];
}

export interface CodeChange {
  path: string;
  kind: "added" | "modified" | "deleted";
}

export interface CodeCheckpoint {
  id: string;
  files: CodeChange[];
}

export interface GitIdentity {
  name: string;
  email: string;
}

export type ProjectGit =
  | { status: "missing"; files: string[]; total: number; withheld: string[]; lacksIgnore: boolean; identity: GitIdentity | null }
  | { status: "inside"; root: string }
  | { status: "blocked"; reason: string }
  | { status: "ready"; branch: string | null; identity: GitIdentity | null };

export interface OpenTask {
  id: string;
  title: string;
  projectPath: string;
}

export interface ContextRef {
  /** Relative path of the `.fig`. */
  file: string;
  nodeId: string;
  name: string;
}

export interface Task {
  id: string;
  /** Reported by the list only, never persisted in the task. */
  inOtherWindow?: boolean;
  project: string;
  title: string;
  description: string;
  state: "draft" | "active" | "done" | "discarded";
  context: ContextRef[];
  base: { branch: string; commit: string } | null;
  branch: string | null;
  copy: string | null;
  carried: string | null;
  localFiles: Record<string, string>;
  /** `undone`: it left the files, with itself or with an earlier one. */
  requests: { id: string; area: AgentMode; title: string; before: string; after: string; undone: boolean }[];
  result: string | null;
  /** What the `result` changed. */
  files: CodeChange[];
  /** Commit of the branch when the task ended. */
  tip: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StartOffer {
  /** Branch where the folder is. */
  base: string;
  changes: CodeChange[];
  withheld: string[];
  /** Ignored by Git, that the person may take. */
  localFiles: string[];
  revision: string;
}

export interface StartChoice {
  carry: boolean;
  localFiles: string[];
  revision: string;
}

export interface TaskConflict {
  path: string;
  /** `choice`: binary, or deleted on one side. */
  kind: "text" | "fig" | "choice";
  /** Whether each side has the file. Choosing one that does not deletes it. */
  inTask: boolean;
  inBase: boolean;
}

/** What stays with each side of a `.fig` in conflict, `null` when it cannot be opened, and the sizes in bytes. The
 * images that both have are only in `task`. */
export interface TaskFigVersions {
  task: ParsedFigDocument | null;
  base: ParsedFigDocument | null;
  taskSize: number;
  baseSize: number;
}

/** The account of the GitHub CLI. `missing`: it is not in this computer. */
export type GithubAccount = { kind: "missing" } | { kind: "signedOut" } | { kind: "ready"; user: string };

/** The repository of the open project on GitHub. */
export interface GithubConnection {
  /** `owner/name`. */
  repo: string;
  user: string;
  /** Name of the remote in the repository. */
  remote: string;
  /** The main branch, there and here. */
  branch: string;
  public: boolean;
  /** When both main branches were the same. `null`: there are commits to send or to bring. */
  sentAt: string | null;
}

/** What goes to GitHub: only `branch`, with its whole history. */
export interface ConnectOffer {
  /** The remotes that are on GitHub, with `owner/name`. */
  remotes: [name: string, repo: string][];
  /** For a new repository. */
  name: string;
  branch: string;
  commits: number;
  /** Files of the history that Braid never commits. They go with it. */
  withheldInHistory: string[];
  revision: string;
}

/** A repository where the account can send. */
export interface GithubRepository {
  /** `owner/name`. */
  repo: string;
  public: boolean;
}

/** `existing`: as `githubRepository` gave it and the person saw it. With another visibility now, nothing is sent. */
export type ConnectTarget = { create: { name: string; public: boolean } } | { existing: GithubRepository };

/** Why a task cannot be concluded now. */
export type TaskBlocker =
  /** `null`: a detached `HEAD`. */
  | { kind: "otherBranch"; current: string | null }
  | { kind: "otherWorktree"; path: string }
  | { kind: "unfinished" }
  /** `missing`: the ones that are not in the folder, which are in none of the `files`. */
  | { kind: "folderChanges"; files: string[]; missing: string[] }
  /** Files that the task has with a conflict still in them. */
  | { kind: "markers"; files: string[] }
  | { kind: "baseGone" };

export interface TaskReview {
  files: CodeChange[];
  /** Those of the files that are in no commit yet. */
  pending: CodeChange[];
  withheld: string[];
  diff: string;
  diffCut: boolean;
  baseAdvanced: boolean;
  blocker: TaskBlocker | null;
  /** Not in Git, and lost with the copy. A `path` that ends in `/` is a folder, chosen as a whole.
   * `replaces`: the folder of the project has another one in the place of it, or of a file in it. */
  leftovers: { path: string; replaces: boolean }[];
  /** Files of Braid outside Git, which a conclusion takes to the folder by itself and a discard loses. */
  ofBraid: string[];
  /** Folders of dependencies and builds that go away with the copy, without a question. */
  generated: string[];
  revision: string;
}

export interface ExperimentStatus {
  active: boolean;
  resume: boolean;
  files: CodeChange[];
  revision: string | null;
  reviewFailure: { reason: string; discardToken: string } | null;
}

export interface AgentResult {
  checkpoint?: CodeCheckpoint | null;
  /** With a task open: the commit of this request. `request` is null when the branch did not move. */
  task?: {
    request: string | null;
    title: string;
    files: CodeChange[];
    /** Changed files that stay out of the result, such as `.env`, also when the agent committed them. */
    withheld: string[];
  } | null;
  comparison?: VisualComparison | null;
  model: string | null;
  /** The reasoning level, for agents that keep it apart from the model. */
  thoughtLevel?: string | null;
  /** Token tasks: what the agent was shown. Its proposal only has what differs from it. */
  tokenBaseline?: TokenBaseline | null;
  appliedSkills: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  stopReason: string;
  warnings: string[];
  screenshot: string | null;
  screenshotPath?: string | null;
  activity: { completedTools: number; failedTools: number; filesWritten: string[] };
}

export interface TokenMatch {
  name: string;
  target: string | null;
  status: "matched" | "missing" | "framework-builtin";
  ambiguousWith: string[];
  ambiguousFrom: string[];
}

interface GroundingCandidate {
  component: string;
  importPath: string;
  file: string;
  exportType: string;
}

export interface DesignGrounding {
  components: {
    name: string;
    match: GroundingCandidate | null;
    matchedProps: string[];
    unmatchedProps: string[];
    ambiguousWith: GroundingCandidate[];
    staleOverride: boolean;
    /** Key in `savedLinks`. With `staleOverride`, `match` is another component. */
    savedLink?: string;
  }[];
  savedLinks: Record<string, {
    component: string;
    importPath: string;
    exportType: string;
    notes?: string;
    /** A fixed value wins over the prop of Figma. */
    props: { figmaProp: string; codeProp: string; fixedValue?: string }[];
  }>;
  tokens: TokenMatch[];
  icons: {
    name: string;
    nodeIds: string[];
    matches: { source: string; export?: string; import: "url" | "component"; color: "currentColor" | "fixed" | "mixed" }[];
  }[];
}

interface DesignChange {
  id: string;
  path: string;
}

export interface DesignDiff {
  added: (DesignChange & { node: Record<string, unknown> })[];
  removed: DesignChange[];
  changed: (DesignChange & { fields: { field: string; before: unknown; after: unknown }[] })[];
}

export type LintPreset = "recommended" | "strict" | "accessibility";

export interface LintReport {
  total: number;
  findings: {
    nodeId: string;
    name: string;
    rule: string;
    message: string;
    severity: "error" | "warning" | "info";
    snap?: [number, number];
  }[];
}

export interface DesignGuide {
  name: string;
  swatches: string[];
}

export interface McpSessionActivity {
  enabled: boolean;
  calls: {
    tool: string;
    source: "canvas" | "code" | "external";
    durationMs: number;
    ok: boolean;
    docId: string | null;
    nodeIds: string[];
    payload: Record<string, string | number>;
  }[];
}

/** A page of the app, as its `src/routes.ts` lists it. */
export interface AppRoute {
  path: string;
  name: string;
  file: string | null;
}
