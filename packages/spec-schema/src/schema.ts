import { z } from 'zod';

export const SCHEMA_VERSION = '1.0.0' as const;

export const LcscIdSchema = z
  .string()
  .regex(/^C\d+$/, 'LCSC part number must start with "C" followed by digits');

export const MetaSchema = z.object({
  projectName: z.string().min(1),
  schematicName: z.string().min(1),
  pcbName: z.string().min(1),
  sourcePdf: z.string().min(1),
  sourceBom: z.string().min(1).optional(),
  sourceRules: z.string().min(1).optional(),
  pageCount: z.number().int().min(1).default(1),
  unit: z.enum(['10mil', 'mm']).default('10mil'),
  version: z.string().min(1).default('V1.0'),
});

export const BomItemSchema = z.object({
  item: z.number().int().min(1),
  type: z.string().min(1),
  designators: z.array(z.string().min(1)).min(1),
  qty: z.number().int().min(1),
  footprint: z.string().min(1),
  value: z.string().min(1),
  tolerance: z.string().min(1).optional(),
  lcsc: LcscIdSchema.nullable(),
});

export const ResolvedPinSchema = z.object({
  number: z.string().min(1),
  name: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});

export const ComponentSchema = z.object({
  designator: z.string().min(1),
  type: z.string().min(1),
  value: z.string().min(1),
  footprint: z.string().min(1),
  lcsc: LcscIdSchema.nullable(),
  pinCount: z.number().int().min(1).optional(),
  blockId: z.string().min(1).optional(),
  rotation: z.number().optional(),
  mirror: z.boolean().optional(),
  displayProps: z.array(z.string().min(1)).optional(),
  probeStatus: z.enum(['pending', 'resolved']).default('pending'),
  resolvedPins: z.record(z.string(), ResolvedPinSchema).optional(),
});

export const SymbolOverrideSchema = z.object({
  lcsc: LcscIdSchema,
  designators: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1),
  patchMode: z.enum(['esym_file', 'pin_remap', 'manual']),
  esymPath: z.string().min(1).optional(),
  pinRemap: z.record(z.string(), z.string()).optional(),
});

export const BlockSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  page: z.number().int().min(1).default(1),
  components: z.array(z.string().min(1)).optional(),
  frameStyle: z.enum(['solid', 'dashed', 'none']).default('solid'),
  gridBox: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .optional(),
});

export const PinRefSchema = z.object({
  designator: z.string().min(1),
  pin: z.string().min(1),
  pinRefType: z.enum(['numeric', 'symbolic']).default('numeric'),
});

export const NetSchema = z.object({
  name: z.string().min(1),
  unnamed: z.boolean().default(false),
  isPower: z.boolean().default(false),
  isGround: z.boolean().default(false),
  pins: z.array(PinRefSchema).min(1),
});

export const NetPortSchema = z.object({
  fromNet: z.string().min(1),
  toNet: z.string().min(1),
  direction: z.enum(['bidirectional', 'input', 'output', 'passive']).default('bidirectional'),
  page: z.number().int().min(1).default(1),
});

export const NcPinSchema = z.object({
  designator: z.string().min(1),
  pin: z.string().min(1),
  reason: z.string().optional(),
});

export const DiffPairRuleSchema = z.object({
  name: z.string().min(1),
  posNet: z.string().min(1),
  negNet: z.string().min(1),
  widthMil: z.number().positive().optional(),
  gapMil: z.number().positive().optional(),
});

export const LockedPlacementSchema = z.object({
  designator: z.string().min(1),
  xMm: z.number(),
  yMm: z.number(),
  rotationDeg: z.number(),
  layer: z.enum(['Top', 'Bottom']).default('Top'),
  locked: z.boolean().default(true),
  silkNote: z.string().optional(),
});

export const PlacementHintSchema = z.object({
  designators: z.array(z.string().min(1)).min(1),
  rule: z.enum(['edge', 'near', 'decoupling', 'group']),
  target: z.string().min(1).optional(),
  // Measured PCB pad offset relative to the unrotated target anchor, never schematic coordinates.
  targetOffsetMm: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  note: z.string().optional(),
});

export const SpecialRoutingHintSchema = z.object({
  kind: z.enum([
    'kelvin',
    'crystal_guard',
    'diff_pair',
    'rf_keepout',
    'multi_via_power',
    'analog_digital_split',
    'teardrop',
    'silkscreen_style',
  ]),
  priority: z.enum(['P0', 'P1', 'P2']),
  targets: z.array(z.string().min(1)).min(1),
  instruction: z.string().min(1),
});

export const PcbConstraintsSchema = z.object({
  layers: z.number().int().min(1).default(2),
  boardOutline: z
    .object({
      widthMm: z.number().positive(),
      heightMm: z.number().positive(),
      cornerRadiusMm: z.number().min(0).default(0),
      lineWidthMm: z.number().positive().default(0.254),
      origin: z.enum(['bottom-left', 'top-left', 'center']).default('bottom-left'),
      locked: z.boolean().default(true),
    })
    .optional(),
  rules: z
    .object({
      clearanceMil: z.number().positive().optional(),
      minTrackWidthMil: z.number().positive().optional(),
      powerRuleName: z.string().min(1).optional(),
      powerDefaultWidthMil: z.number().positive().optional(),
      powerMinWidthMil: z.number().positive().optional(),
      powerNets: z.array(z.string().min(1)).optional(),
      minViaOuterMil: z.number().positive().optional(),
      minViaInnerMil: z.number().positive().optional(),
      diffPairs: z.array(DiffPairRuleSchema).optional(),
    })
    .optional(),
  lockedPlacements: z.array(LockedPlacementSchema).default([]),
  placementHints: z.array(PlacementHintSchema).default([]),
  specialRouting: z.array(SpecialRoutingHintSchema).default([]),
});

export const Gate1CategorySchema = z.enum([
  'MISSING_LCSC',
  'BOM_MISMATCH',
  'PIN_UNACCOUNTED',
  'PIN_CONFLICT',
  'SINGLE_PIN_NET',
  'SIMILAR_NET_NAME',
  'SYMBOLIC_PIN_UNRESOLVED',
  'SYMBOL_OVERRIDE',
]);

export const Gate1QuestionSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['blocker', 'warning']),
  category: Gate1CategorySchema,
  target: z.string().min(1),
  message: z.string().min(1),
  candidates: z.array(z.string().min(1)).optional(),
  resolution: z.string().min(1).nullable().default(null),
});

export const Gate2HandoffItemSchema = z.object({
  id: z.string().min(1),
  priority: z.enum(['P0', 'P1', 'P2']),
  category: z.string().min(1),
  targets: z.array(z.string().min(1)).min(1),
  instruction: z.string().min(1),
  done: z.boolean().default(false),
});

export const HumanReviewSchema = z.object({
  gate1OpenQuestions: z.array(Gate1QuestionSchema).default([]),
  gate2HandoffChecklist: z.array(Gate2HandoffItemSchema).default([]),
});

export const DesignSpecSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
  meta: MetaSchema,
  bom: z.array(BomItemSchema),
  components: z.array(ComponentSchema),
  symbolOverrides: z.array(SymbolOverrideSchema).default([]),
  blocks: z.array(BlockSchema).default([]),
  nets: z.array(NetSchema),
  netPorts: z.array(NetPortSchema).default([]),
  ncPins: z.array(NcPinSchema).default([]),
  pcbConstraints: PcbConstraintsSchema.optional(),
  humanReview: HumanReviewSchema.default({
    gate1OpenQuestions: [],
    gate2HandoffChecklist: [],
  }),
});

export type DesignSpec = z.infer<typeof DesignSpecSchema>;
export type BomItem = z.infer<typeof BomItemSchema>;
export type ComponentSpec = z.infer<typeof ComponentSchema>;
export type NetSpec = z.infer<typeof NetSchema>;
export type NetPortSpec = z.infer<typeof NetPortSchema>;
export type NcPinSpec = z.infer<typeof NcPinSchema>;
export type PinRef = z.infer<typeof PinRefSchema>;
export type Gate1Question = z.infer<typeof Gate1QuestionSchema>;
export type Gate2HandoffItem = z.infer<typeof Gate2HandoffItemSchema>;

export function parseDesignSpec(input: unknown): DesignSpec {
  return DesignSpecSchema.parse(input);
}
