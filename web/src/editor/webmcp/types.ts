/**
 * 智能体工具面统一契约（spec 0001 实现决策 1，调研 webmcp-browser-agent §3.2）：
 * 浏览器无关——工具描述符 / 结果 / 上下文 / 适配器接口。形状向 MCP/WebMCP
 * 对齐（事实标准），WebMCP 适配器近乎恒等映射，其他适配器做减法。
 *
 * 纪律：execute 只依赖 EditorSession 与寻址层（registry），适配器只负责把
 * 描述符广播给各自智能体运行时、把调用送回 execute——新增适配器 = 新增一个
 * 文件，工具层与桥零改动（调研 §3.3 决定 1）。
 */

/** 对齐 MCP/WebMCP 注解语义的中立词汇表（浏览器按 hint 决定确认/过滤策略） */
export interface ToolAnnotations {
    /** true = 只读无副作用（调用不改变文档状态） */
    readOnlyHint?: boolean
    /** true = 重大/不可逆动作（浏览器中介强制人工确认，如 save_template） */
    consequentialHint?: boolean
    /** true = 输出含不可信内容（UGC 等，浏览器谨慎呈现） */
    untrustedContentHint?: boolean
}

/** 工具入参 schema：仅 object 顶层（MCP 惯例），宽松校验在桥（bridge.validateToolArgs） */
export interface JsonSchemaProperty {
    type?: 'string' | 'number' | 'boolean' | 'array' | 'object'
    description?: string
    enum?: readonly string[]
    items?: JsonSchemaProperty
    properties?: Record<string, JsonSchemaProperty>
}

export interface JsonSchema {
    type: 'object'
    properties?: Record<string, JsonSchemaProperty>
    required?: readonly string[]
}

/** 标准化结果（MCP content 形状；本工具面只产文本段） */
export interface ToolTextContent {
    type: 'text'
    text: string
}

export interface ToolResult {
    content: ReadonlyArray<ToolTextContent>
}

/** execute 第二参：适配器透传的取消信号（浏览器侧 AbortController 生命周期） */
export interface ToolContext {
    signal: AbortSignal
}

/** 单个工具的统一描述符：注册表产出、各适配器消费 */
export interface ToolDescriptor {
    name: string
    description: string
    inputSchema: JsonSchema
    annotations?: ToolAnnotations
    execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>
}

/**
 * 适配器统一接口：特性检测 + 一次性整批注册 + 生命周期。start 失败由桥整批
 * 回滚（调 stop 后上抛）；stop 幂等，注销全部已注册工具。
 */
export interface AgentBridgeAdapter {
    readonly id: string
    isSupported(): boolean
    start(tools: readonly ToolDescriptor[]): Promise<void>
    stop(): Promise<void>
}

/** startAgentTools 的返回句柄：编辑器页卸载时 stop（幂等） */
export interface AgentToolsHandle {
    stop(): Promise<void>
}

/**
 * docVersion 镜像跟踪（宿主桥）：单调序数，与内核 docVersion 同语义（已提交
 * 事务/undo/redo/openDocument 各 +1、零变更不计）；宿主安装的 canvas-editor
 * 发布版尚无内核字段，桥经 store doc 通知镜像计数。
 */
export interface DocVersionTracker {
    current(): number
    dispose(): void
}

/**
 * save_template 的宿主保存编排结果（FR-8 注入面契约）：宿主既有保存编排
 * （EditorPage runDocumentSave 全量 PUT 通道）经此受控接口进入工具面——execute
 * 勿直连网络，测试以受控替身注入。成功携带落库凭据（模板 id + 服务端记录时间戳，
 * 即保存结果摘要的版本凭据）；失败携带可读原因（本地文档与 docVersion 的冻结由
 * 工具面保证，见 registry.saveTemplateDescriptor）。
 */
export type SaveTemplateOutcome =
    | { ok: true; templateId: number; updatedAt: string }
    | { ok: false; reason: string }

/** 宿主保存编排注入函数：无参调用（保存目标 = 宿主当前打开的模板） */
export type SaveTemplateOrchestration = () => Promise<SaveTemplateOutcome>

/**
 * 工具面构建依赖（registry.buildToolDescriptors 第三参）：按注入裁剪清单——
 * saveTemplate 缺省 = 宿主未接线 → save_template 不注册（降级不虚设工具）。
 */
export interface ToolSurfaceDeps {
    saveTemplate?: SaveTemplateOrchestration
}
