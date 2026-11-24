/**
 * 工具描述符表（spec 0001 实现决策 1，调研 §3.1）：execute 闭包只依赖
 * EditorSession 与寻址层（selectors），与任何适配器无关——适配器只广播描述符、
 * 把调用送回 execute。UI 同源（实现决策 7）：execute 读宿主 EditorSession
 * 现有状态（store.doc / store.ui），画布与面板经既有订阅自动同步。
 *
 * 只读面 4 个（票 0001 tracer + 票 0002 补全）：get_template_overview /
 * get_layer_detail / find_layers / get_datasource_fields，全部 readOnlyHint:true
 * 且调用不推进 docVersion；round 1 写面 6 个与 save_template 在票 0003–0005 扩表。
 */
import {
    LAYER_TYPES,
    buildLayerOutline,
    resolveLayer,
    schemaChildEntries,
    type EditorSession,
    type ExpressionSchemaNode,
    type LayerOutlineNode,
} from '@hankchen/canvas-editor'

import { formatLayerAddress, parseLayerAddress } from './selectors'
import type { ToolDescriptor, ToolResult } from './types'

/** 标准化结果快捷构造（本工具面只产单文本段） */
function textResult(text: string): ToolResult {
    return { content: [{ type: 'text', text }] }
}

/** 只读大纲节点 → 机器地址摘要（JSON 友好平铺；无表达式/子树时省键） */
function summarizeOutlineNode(node: LayerOutlineNode): Record<string, unknown> {
    return {
        address: formatLayerAddress(node.path),
        name: node.name,
        type: node.type,
        role: node.role,
        visible: node.visible,
        ...(node.expressionPrefix !== '' ? { expressionPrefix: node.expressionPrefix } : {}),
        ...(node.children.length > 0 ? { children: node.children.map(summarizeOutlineNode) } : {}),
    }
}

/**
 * 当前模板概览 JSON（只读）：画布尺寸与背景（当前页画布，宿主多页编排的
 * 会话态文档）+ 图层大纲摘要 + docVersion。无打开文档时降级 hasDocument:false
 * （只读工具恒可枚举，写工具的「无模板不注册」属写面策略）。
 */
function templateOverviewJson(session: EditorSession, docVersion: number): string {
    const doc = session.store.doc
    if (doc === null) {
        return JSON.stringify({ hasDocument: false, docVersion })
    }
    const outline = buildLayerOutline(doc, session.store.ui.lockedPaths).map(summarizeOutlineNode)
    return JSON.stringify({
        hasDocument: true,
        canvas: { width: doc.width, height: doc.height, background: doc.background },
        layerOutline: outline,
        docVersion,
    })
}

function getTemplateOverviewDescriptor(
    session: EditorSession,
    getDocVersion: () => number,
): ToolDescriptor {
    return {
        name: 'get_template_overview',
        description:
            '读取当前模板概览（只读）：画布尺寸与背景、图层大纲摘要（每层机器地址/名称/类型/可见性/表达式前缀）与当前文档版本 docVersion。后续写操作需携带该版本作新鲜度凭据。',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        execute: async () => ({
            content: [{ type: 'text', text: templateOverviewJson(session, getDocVersion()) }],
        }),
    }
}

/**
 * 指定图层详情 JSON（只读）：按机器地址解析图层并返回完整 spec（resolveLayer
 * 对文档解析，越界/形态不符返回 null）。地址语法不符与无对应图层是两条独立
 * 失败路径，各自返回可自纠错误描述（点名原地址 + 下一步指引），不报错不断桥。
 */
function getLayerDetailDescriptor(
    session: EditorSession,
    getDocVersion: () => number,
): ToolDescriptor {
    return {
        name: 'get_layer_detail',
        description:
            '读取指定图层的完整 spec（只读）：入参 path 为机器地址（get_template_overview / find_layers 返回的 address），返回该层全部字段与当前 docVersion。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '图层机器地址，如 layers/0 或 layers/1/rows/2/cells/0/content' },
            },
            required: ['path'],
        },
        annotations: { readOnlyHint: true },
        execute: async (args) => {
            const doc = session.store.doc
            if (doc === null) {
                return textResult(JSON.stringify({ hasDocument: false, docVersion: getDocVersion() }))
            }
            const raw = String(args.path)
            const path = parseLayerAddress(raw)
            if (path === null) {
                return textResult(
                    `图层地址语法不符："${raw}"。地址形如 layers/0 或 layers/1/rows/2/…（见 get_template_overview 大纲的 address），请修正后重试。`,
                )
            }
            const layer = resolveLayer(doc, path)
            if (layer === null) {
                return textResult(
                    `图层地址 "${raw}" 在当前模板无对应图层。可调 find_layers 获取有效 path 清单后再试。`,
                )
            }
            return textResult(
                JSON.stringify({
                    hasDocument: true,
                    address: formatLayerAddress(path),
                    docVersion: getDocVersion(),
                    layer,
                }),
            )
        },
    }
}

/** find_layers 过滤条件（三条件同时提供按 AND 收敛；未提供的条件不过滤） */
interface LayerFilter {
    type?: string
    nameIncludes?: string
    hasExpression?: boolean
}

function matchesLayerFilter(node: LayerOutlineNode, filter: LayerFilter): boolean {
    if (filter.type !== undefined && node.type !== filter.type) return false
    if (filter.nameIncludes !== undefined && !node.name.includes(filter.nameIncludes)) return false
    if (filter.hasExpression !== undefined && (node.expressionPrefix !== '') !== filter.hasExpression) return false
    return true
}

/** 大纲树按条件过滤，收集命中节点的机器地址（文档声明序） */
function collectLayerAddresses(outline: readonly LayerOutlineNode[], filter: LayerFilter): string[] {
    const addresses: string[] = []
    const walk = (node: LayerOutlineNode): void => {
        if (matchesLayerFilter(node, filter)) addresses.push(formatLayerAddress(node.path))
        node.children.forEach(walk)
    }
    outline.forEach(walk)
    return addresses
}

/** find_layers 过滤入参 → 领域过滤条件（桥已宽松校验声明类型，此处只收敛键面） */
function layerFilterOf(args: Record<string, unknown>): LayerFilter {
    return {
        ...(typeof args.type === 'string' ? { type: args.type } : {}),
        ...(typeof args.nameIncludes === 'string' ? { nameIncludes: args.nameIncludes } : {}),
        ...(typeof args.hasExpression === 'boolean' ? { hasExpression: args.hasExpression } : {}),
    }
}

function findLayersDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'find_layers',
        description:
            '按条件过滤图层大纲并返回命中层的机器地址清单（只读）：type 按图层类型、nameIncludes 按名称含子串、hasExpression 按是否接线 {{表达式}}；多条件 AND 收敛，空匹配返回空清单（非错误）。',
        inputSchema: {
            type: 'object',
            properties: {
                type: {
                    type: 'string',
                    enum: LAYER_TYPES,
                    description: '按图层类型过滤（内核 LAYER_TYPES 注册表值，同概览大纲的 type 字段）',
                },
                nameIncludes: { type: 'string', description: '按名称含子串过滤' },
                hasExpression: { type: 'boolean', description: 'true=仅含 {{表达式}} 的图层；false=仅不含' },
            },
        },
        annotations: { readOnlyHint: true },
        execute: async (args) => {
            const doc = session.store.doc
            if (doc === null) {
                return textResult(
                    JSON.stringify({ hasDocument: false, count: 0, paths: [], docVersion: getDocVersion() }),
                )
            }
            const outline = buildLayerOutline(doc, session.store.ui.lockedPaths)
            const paths = collectLayerAddresses(outline, layerFilterOf(args))
            return textResult(
                JSON.stringify({ hasDocument: true, count: paths.length, paths, docVersion: getDocVersion() }),
            )
        },
    }
}

/** 数据源字段清单条目（JSON 友好平铺；未声明 type/description/format 时省键） */
interface DataSourceFieldEntry {
    path: string
    type?: string
    description?: string
    format?: string
}

/**
 * 数组节点判定（内核 D9 口径：type 声明为 array 或声明了 items）：数组收敛为
 * 叶子不入列——具名段下钻数组在求值器是静默空串，字段清单不得怂恿智能体写
 * 渲染为空白的表达式。
 */
function isArraySchemaNode(node: ExpressionSchemaNode): boolean {
    return node.type === 'array' || node.items !== undefined
}

/**
 * 数据源 schema 形状树 → 点路径字段清单：复用内核 schemaChildEntries 一层下钻
 * 原语（声明序；数组节点收敛叶子），分支节点递归平铺、叶子节点入列——点路径
 * 即表达式可引用的字段名（FR-4 接线 {{student.name}} 的同一种写法）。
 */
function flattenSchemaFields(
    node: ExpressionSchemaNode,
    prefix: string,
    fields: DataSourceFieldEntry[],
): DataSourceFieldEntry[] {
    for (const entry of schemaChildEntries(node).entries) {
        const path = prefix === '' ? entry.key : `${prefix}.${entry.key}`
        if (isArraySchemaNode(entry.node)) continue
        if (schemaChildEntries(entry.node).entries.length === 0) {
            fields.push({
                path,
                ...(entry.node.type !== undefined ? { type: entry.node.type } : {}),
                ...(entry.node.description !== undefined ? { description: entry.node.description } : {}),
                ...(entry.node.format !== undefined ? { format: entry.node.format } : {}),
            })
        } else {
            flattenSchemaFields(entry.node, path, fields)
        }
    }
    return fields
}

/**
 * 绑定数据源的字段清单（只读）：读会话态 schema 声明（宿主经
 * setDataSourceSchema 注入，UI 同源）。未绑定/注入被拒（声明为 null）返回空
 * 清单 + 提示文本，不报错（票面验收标准第 2 条）。
 */
function getDatasourceFieldsDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'get_datasource_fields',
        description:
            '读取当前模板绑定数据源的字段清单（只读）：每条含点路径 path（表达式 {{字段}} 的引用名）、类型 type、可选 description/format。未绑定数据源返回空清单与提示（非错误）。',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        execute: async () => {
            const schema = session.store.ui.dataSourceSchema
            if (schema === null) {
                return textResult(
                    JSON.stringify({
                        bound: false,
                        count: 0,
                        fields: [],
                        hint: '当前模板未绑定数据源：字段清单为空。可在编辑器数据源抽屉绑定数据源后重试。',
                        docVersion: getDocVersion(),
                    }),
                )
            }
            const fields = flattenSchemaFields(schema, '', [])
            return textResult(
                JSON.stringify({ bound: true, count: fields.length, fields, docVersion: getDocVersion() }),
            )
        },
    }
}

/**
 * 本票工具面（只读 4 个）。getDocVersion 注入 docVersion 凭据源（宿主桥镜像，
 * 见 bridge.createDocVersionTracker）——execute 仍只依赖 EditorSession 及其派生
 * 状态。
 */
export function buildToolDescriptors(
    session: EditorSession,
    getDocVersion: () => number,
): readonly ToolDescriptor[] {
    return [
        getTemplateOverviewDescriptor(session, getDocVersion),
        getLayerDetailDescriptor(session, getDocVersion),
        findLayersDescriptor(session, getDocVersion),
        getDatasourceFieldsDescriptor(session, getDocVersion),
    ]
}
