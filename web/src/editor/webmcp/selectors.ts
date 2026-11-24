/**
 * 寻址与 docVersion 过期校验纯函数（spec 0001 实现决策 1：工具注册表依赖的
 * 寻址层；seam 2 表驱动单测）。与 editor-vue 的 formatLayerPath（中文 UI 标签）
 * 分立——这里是智能体工具面的机器稳定地址（'layers/0/rows/2'），解析/格式化
 * 往返恒等。
 *
 * 地址语法 = 内核容器树投影：'layers' + 根下标，后接零或多个组——rows/cells
 * 带下标、template/content 不带；下标非负整数、无前导零（规范形）。
 */
import type { LayerPath } from '@hankchen/canvas-editor'

/** 容器段关键字（内核 childLists 的段名域；rows/cells 配对下标，其余无下标） */
const CONTAINER_KEYWORDS = new Set(['rows', 'cells', 'template', 'content'])

/** 带下标的容器段（其后必须紧跟 /^\d+$/ 段） */
const KEYWORDS_WITH_INDEX = new Set(['rows', 'cells'])

/** 下标段：非负整数、无前导零（'0' 合法，'01' 拒绝——保持规范形往返恒等） */
const INDEX_PATTERN = /^(0|[1-9]\d*)$/

/** LayerPath → 机器地址串（逐段斜杠连接；路径合法性由调用方保证） */
export function formatLayerAddress(path: LayerPath): string {
    return path.map(String).join('/')
}

/**
 * 机器地址串 → LayerPath；语法不符返回 null（调用方回可自纠错误描述）。
 * 逐段校验：头段 'layers'、根下标、其后关键字与下标按容器语法交替。
 */
export function parseLayerAddress(raw: string): LayerPath | null {
    const segments = raw.split('/')
    if (segments.length < 2 || segments.some((segment) => segment === '')) return null
    if (segments[0] !== 'layers' || !INDEX_PATTERN.test(segments[1]!)) return null

    const path: (string | number)[] = ['layers', Number(segments[1])]
    let index = 2
    while (index < segments.length) {
        const keyword = segments[index]!
        if (!CONTAINER_KEYWORDS.has(keyword)) return null
        path.push(keyword)
        index += 1
        if (KEYWORDS_WITH_INDEX.has(keyword)) {
            const value = segments[index]
            if (value === undefined || !INDEX_PATTERN.test(value)) return null
            path.push(Number(value))
            index += 1
        }
    }
    return path as LayerPath
}

/**
 * docVersion 过期判定（spec 实现决策 3 stale state rejection 的判定原语）：
 * 单调序数只等值通过——持有 ≠ 当前即过期（内核计数与宿主镜像共用同一语义，
 * 含 openDocument 计步，旧文档版本在新文档上必不等）。
 */
export function isDocVersionStale(heldVersion: number, currentVersion: number): boolean {
    return heldVersion !== currentVersion
}

/**
 * 写前新鲜度校验入口（票 0003，FR-7）：写工具在触碰文档前调用——新鲜返回
 * null 放行；过期返回可自纠拒绝文案（点名持有/当前版本 + 重读指引）。拒绝
 * 发生在任何 session 写调用之前，文档与版本零变更（无部分写入）。
 */
export function staleWriteRejection(heldVersion: number, currentVersion: number): string | null {
    if (!isDocVersionStale(heldVersion, currentVersion)) return null
    return (
        `写操作被拒绝：调用携带的 docVersion=${heldVersion} 已过期（当前 docVersion=${currentVersion}），` +
        '文档在读取后被其他操作修改过。本次调用未产生任何变更；' +
        '请先调 get_template_overview 重读最新大纲与版本，再以新版本重试。'
    )
}
