/**
 * 寻址与 docVersion 过期校验纯函数（spec 0001 seam 2，工单 0001 selectors）：
 * - 图层地址串 ⇄ LayerPath：智能体工具面统一用机器稳定地址（'layers/0/rows/2'），
 *   与 editor-vue 的中文 UI 标签 formatLayerPath 分立（那是给人看的，这是给
 *   智能体回传/再寻址用的）；
 * - 语法 = 内核容器树投影：'layers' + 根下标，后接零或多个组——rows/cells 带下标、
 *   template/content 不带；下标非负整数、无前导零（规范形，往返恒等）；
 * - isDocVersionStale：单调序数只等值通过——持有 ≠ 当前即过期（含异常的高值，
 *   不放行）。内核 docVersion（含 undo/redo/openDocument 计步）与宿主镜像共用
 *   同一判定。
 */
import { describe, expect, it } from 'vitest'

import type { LayerPath } from '@hankchen/canvas-editor'

import { formatLayerAddress, isDocVersionStale, parseLayerAddress, staleWriteRejection } from './selectors'

interface ParseCase {
    name: string
    raw: string
    want: readonly (string | number)[] | null
}

const parseCases: ParseCase[] = [
    { name: '根层地址解析为数组路径', raw: 'layers/0', want: ['layers', 0] },
    { name: '格内容地址（content 不带下标）', raw: 'layers/0/content', want: ['layers', 0, 'content'] },
    { name: '表格行地址', raw: 'layers/1/rows/2', want: ['layers', 1, 'rows', 2] },
    { name: '表格格地址', raw: 'layers/1/rows/2/cells/0', want: ['layers', 1, 'rows', 2, 'cells', 0] },
    {
        name: '格内容深层地址全链',
        raw: 'layers/1/rows/2/cells/0/content',
        want: ['layers', 1, 'rows', 2, 'cells', 0, 'content'],
    },
    { name: '行模板地址（template 不带下标）', raw: 'layers/0/template', want: ['layers', 0, 'template'] },
    { name: '行模板的格地址', raw: 'layers/0/template/cells/1', want: ['layers', 0, 'template', 'cells', 1] },
    { name: '空串拒绝', raw: '', want: null },
    { name: '缺根下标拒绝', raw: 'layers', want: null },
    { name: '头段非 layers 拒绝', raw: 'page/0', want: null },
    { name: '下标非数字拒绝', raw: 'layers/x', want: null },
    { name: '负下标拒绝', raw: 'layers/-1', want: null },
    { name: '前导零下标拒绝（非规范形）', raw: 'layers/01', want: null },
    { name: '未知关键字段拒绝', raw: 'layers/0/rows/1/leaf', want: null },
    { name: 'rows 缺下标拒绝', raw: 'layers/0/rows', want: null },
    { name: 'content 后跟下标拒绝', raw: 'layers/0/content/2', want: null },
    { name: 'template 后跟下标拒绝', raw: 'layers/0/template/2', want: null },
]

describe('parseLayerAddress：地址串 ⇄ LayerPath', () => {
    for (const c of parseCases) {
        it(c.name, () => {
            expect(parseLayerAddress(c.raw)).toEqual(c.want)
        })
    }

    it('每个合法地址格式化后往返恒等', () => {
        for (const c of parseCases) {
            if (c.want === null) continue
            const raw = c.raw
            expect(formatLayerAddress(c.want as LayerPath)).toBe(raw)
            expect(formatLayerAddress(parseLayerAddress(raw)!)).toBe(raw)
        }
    })

    it('formatLayerAddress：嵌套路径逐段斜杠连接', () => {
        expect(formatLayerAddress(['layers', 3, 'rows', 0, 'cells', 2, 'content'])).toBe(
            'layers/3/rows/0/cells/2/content',
        )
    })
})

interface StaleCase {
    name: string
    held: number
    current: number
    want: boolean
}

const staleCases: StaleCase[] = [
    { name: '持有旧版本判过期', held: 5, current: 6, want: true },
    { name: '持有当前版本通过', held: 6, current: 6, want: false },
    { name: '异常高版本按不等判过期（单调序数只等值放行）', held: 7, current: 6, want: true },
    { name: '起版 0 对换文档后的版本 1 判过期（跨文档不复用）', held: 0, current: 1, want: true },
]

describe('isDocVersionStale：持有 ≠ 当前即过期', () => {
    for (const c of staleCases) {
        it(c.name, () => {
            expect(isDocVersionStale(c.held, c.current)).toBe(c.want)
        })
    }
})

// ---- 写前版本校验入口（票 0003，FR-7 stale state rejection）----

describe('staleWriteRejection：写前新鲜度校验入口', () => {
    it('持有当前版本返回 null（放行）', () => {
        expect(staleWriteRejection(6, 6)).toBeNull()
    })

    it('持有旧版本返回拒绝文案：点名当前版本并给重读指引', () => {
        const rejection = staleWriteRejection(5, 6)
        expect(rejection).not.toBeNull()
        expect(rejection).toContain('5')
        expect(rejection).toContain('6')
        expect(rejection).toMatch(/拒绝/)
        expect(rejection).toMatch(/get_template_overview/)
    })

    it('异常高版本同判过期（单调序数只等值放行，与 isDocVersionStale 同门）', () => {
        expect(staleWriteRejection(7, 6)).toMatch(/6/)
    })
})
