// @vitest-environment jsdom
import axe from 'axe-core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { latexApi } from '@/lib/api/latex'
import { PasteImageDialog, prepareTexForKatex } from '../PasteImageDialog'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock-preview')
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn()
  }
})

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
})

function setNativeValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('PasteImageDialog（插图 / 公式 OCR / 三线表 OCR 三选一）', () => {
  it('prepareTexForKatex 规范化 equation/align/label 以便 KaTeX 渲染', () => {
    expect(prepareTexForKatex('\\begin{equation}\nE = mc^2\n\\label{eq:1}\n\\end{equation}')).toBe('E = mc^2')
    expect(prepareTexForKatex('\\begin{align*}\na &= b \\\\ c &= d\n\\end{align*}')).toContain('\\begin{aligned}')
  })

  it('支持切换公式识别模式、预览 KaTeX、编辑源码与确认插入光标处，且无障碍合规', async () => {
    const mockVision = vi.spyOn(latexApi, 'visionToLatex').mockResolvedValue({
      kind: 'formula',
      latex: '\\begin{equation}\nE = mc^2\n\\end{equation}',
      packages: ['amsmath'],
      notes: '请核对上标 2',
      model: 'gpt-4o-mini',
    })
    const onInsert = vi.fn()
    const onOpenChange = vi.fn()
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'eq.png', { type: 'image/png' })

    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <PasteImageDialog
          pid="demo"
          open
          initialFile={file}
          existingPaths={new Set()}
          preambleSources={['\\documentclass{article}']}
          onOpenChange={onOpenChange}
          onUploaded={vi.fn()}
          onInsert={onInsert}
        />,
      )
    })

    // 顶部三选一 Tab 可见且默认为插图模式
    expect(document.querySelector('[data-testid="paste-mode-figure"]')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('[data-testid="paste-mode-formula"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="paste-mode-table"]')).not.toBeNull()

    // 切换到「识别为公式」
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="paste-mode-formula"]')!.click()
    })
    expect(document.querySelector('[data-testid="paste-mode-formula"]')?.getAttribute('aria-selected')).toBe('true')

    // 点击「开始识别」
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="vision-recognize-btn"]')!.click()
    })
    expect(mockVision).toHaveBeenCalledWith('demo', file, 'formula', '')
    expect(onInsert).not.toHaveBeenCalled()

    // 验证 KaTeX 预览与缺包提示
    expect(document.querySelector('[data-testid="vision-katex-preview"] .katex')).not.toBeNull()
    expect(document.querySelector('[data-testid="vision-missing-packages"]')?.textContent).toContain('\\usepackage{amsmath}')

    const res = await axe.run(document.body, {
      resultTypes: ['violations'],
      rules: { 'color-contrast': { enabled: false }, 'scrollable-region-focusable': { enabled: false }, region: { enabled: false } },
    })
    expect(res.violations).toEqual([])

    // 作者编辑源码后再点击「插入光标处」
    const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="vision-latex-editor"]')!
    await act(async () => {
      setNativeValue(editor, '\\begin{equation}\nF = ma\n\\end{equation}')
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="vision-insert-confirm"]')!.click()
    })
    expect(onInsert).toHaveBeenCalledTimes(1)
    expect(onInsert.mock.calls[0]?.[0]).toContain('F = ma')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('支持切换三线表识别模式并展示结构摘要与 booktabs/multirow 缺包提醒', async () => {
    vi.spyOn(latexApi, 'visionToLatex').mockResolvedValue({
      kind: 'table',
      latex: '\\begin{table}[htbp]\n\\begin{tabular}{lr}\n\\toprule\nModel & Acc \\\\\n\\midrule\n\\multirow{2}{*}{Ours} & 91.2 \\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}',
      packages: ['booktabs', 'multirow'],
      notes: '注意数字小数点',
      model: 'gpt-4o-mini',
    })
    const onInsert = vi.fn()
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'tbl.png', { type: 'image/png' })

    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <PasteImageDialog
          pid="demo"
          open
          initialFile={file}
          initialMode="table"
          existingPaths={new Set()}
          preambleSources={['\\usepackage{booktabs}']}
          onOpenChange={vi.fn()}
          onUploaded={vi.fn()}
          onInsert={onInsert}
        />,
      )
    })

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="vision-recognize-btn"]')!.click()
    })
    expect(document.querySelector('[data-testid="vision-table-summary"]')?.textContent).toContain('booktabs')
    expect(document.querySelector('[data-testid="vision-missing-packages"]')?.textContent).toContain('multirow')
    expect(document.querySelector('[data-testid="vision-missing-packages"]')?.textContent).not.toContain('booktabs')

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="vision-insert-confirm"]')!.click()
    })
    expect(onInsert).toHaveBeenCalledTimes(1)
    expect(onInsert.mock.calls[0]?.[0]).toContain('\\toprule')
  })
})
