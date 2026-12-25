// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  SAMPLE_ABLATION_TSV,
  detectClipboardTable,
  detectMissingLatexPackages,
  escapeLatexCell,
  extractNumericValue,
  generateBooktabsLatex,
  parseDelimitedTable,
  parseHtmlTableToBooktabs,
  parseTsvToBooktabs,
} from '../latexTable'

describe('latexTable（CSV/TSV → booktabs 三线表）', () => {
  it('正确解析 TSV 与带引号逗号的 CSV', () => {
    const tsv = parseDelimitedTable(SAMPLE_ABLATION_TSV)
    expect(tsv.headers).toEqual(['Method', 'Acc (%)', 'F1 (%)', 'Latency (ms)'])
    expect(tsv.rows).toHaveLength(3)

    const csv = parseDelimitedTable('Name,"Score, Top-1",Note\n"A, B",91.5,"good %"')
    expect(csv.headers).toEqual(['Name', 'Score, Top-1', 'Note'])
    expect(csv.rows[0]).toEqual(['A, B', '91.5', 'good %'])
  })

  it('准确提取带 ± / 百分号 / 千分位的实验主数值，忽略非数字文本', () => {
    expect(extractNumericValue('91.4 ± 0.2')).toBeCloseTo(91.4)
    expect(extractNumericValue('85.2%')).toBeCloseTo(85.2)
    expect(extractNumericValue('1,234.5')).toBeCloseTo(1234.5)
    expect(extractNumericValue('-0.42 (+0.1)')).toBeCloseTo(-0.42)
    expect(extractNumericValue('ResNet-50')).toBeNull()
    expect(extractNumericValue('—')).toBeNull()
  })

  it('保留完整行内公式并转义特殊字符', () => {
    expect(escapeLatexCell('$\\mathcal{L}_1$')).toBe('$\\mathcal{L}_1$')
    expect(escapeLatexCell('Acc (%) & F1_1')).toBe('Acc (\\%) \\& F1\\_1')
  })

  it('生成带最优 \\textbf 与次优 \\underline 的 booktabs 三线表（支持 min/max、table*、resizebox）', () => {
    const { headers, rows } = parseDelimitedTable(SAMPLE_ABLATION_TSV)
    const tex = generateBooktabsLatex({
      headers,
      rows,
      modes: ['none', 'max', 'max', 'min'],
      caption: '消融实验结果 100%',
      label: 'tab:exp',
      twoColumn: true,
      resizeToWidth: true,
    })
    expect(tex).toContain('\\begin{table*}[htbp]')
    expect(tex).toContain('\\resizebox{\\linewidth}{!}{%')
    expect(tex).toContain('\\toprule')
    expect(tex).toContain('\\midrule')
    expect(tex).toContain('\\bottomrule')
    expect(tex).toContain('\\caption{消融实验结果 100\\%}')
    expect(tex).toContain('\\textbf{91.4 ± 0.2}')
    expect(tex).toContain('\\underline{88.7 ± 0.3}')
    // Latency 越小越好：24.8 最优加粗，31.2 次优下划线
    expect(tex).toContain('\\textbf{24.8}')
    expect(tex).toContain('\\underline{31.2}')
  })

  it('将 HTML <table>（含 colspan/rowspan 及特殊字符）转换为 booktabs 三线表', () => {
    const html = `
      <table>
        <thead>
          <tr>
            <th rowspan="2">Model &amp; Config</th>
            <th colspan="2">Benchmark 100%</th>
          </tr>
          <tr>
            <th>Acc_1</th>
            <th>Cost ($)</th>
          </tr>
        </thead>
        <tbody>
          <tr><td>Base #1</td><td>84.2</td><td>12.5</td></tr>
          <tr><td>Ours \\ A</td><td>91.7</td><td>8.3</td></tr>
        </tbody>
      </table>
    `
    const res = parseHtmlTableToBooktabs(html)
    expect(res).not.toBeNull()
    expect(res!.source).toBe('html')
    expect(res!.rows).toBe(4)
    expect(res!.cols).toBe(3)
    expect(res!.packages).toEqual(['booktabs', 'multirow'])
    // 文本列左对齐 l，数字列右对齐 r
    expect(res!.latex).toContain('\\begin{tabular}{lrr}')
    expect(res!.latex).toContain('\\multirow{2}{*}{Model \\& Config}')
    expect(res!.latex).toContain('\\multicolumn{2}{c}{Benchmark 100\\%}')
    expect(res!.latex).toContain('\\cmidrule(lr){2-3}')
    expect(res!.latex).toContain('Acc\\_1')
    expect(res!.latex).toContain('Cost (\\$)')
    expect(res!.latex).toContain('Base \\#1')
    expect(res!.latex).toContain('Ours \\textbackslash{} A')
    expect(res!.latex).toContain('\\toprule')
    expect(res!.latex).toContain('\\midrule')
    expect(res!.latex).toContain('\\bottomrule')
  })

  it('识别 Excel 多行 TSV 并跳过已有 LaTeX 或单行单列片段', () => {
    const tsv = 'Method\tScore (%)\nBaseline\t80.1\nOurs\t92.4'
    const res = parseTsvToBooktabs(tsv)
    expect(res).not.toBeNull()
    expect(res!.source).toBe('tsv')
    expect(res!.latex).toContain('\\begin{tabular}{lr}')
    expect(res!.latex).toContain('Score (\\%)')
    expect(res!.packages).toEqual(['booktabs'])

    // 已有 LaTeX 不误拦
    expect(parseTsvToBooktabs('\\begin{tabular}{cc}\nA & B \\\\\n1 & 2 \\\\\n\\end{tabular}')).toBeNull()
    // 只有 1 行或 1 列不触发
    expect(parseTsvToBooktabs('OnlyOneRow\tCol2')).toBeNull()
    expect(parseTsvToBooktabs('Row1\nRow2')).toBeNull()

    // detectClipboardTable 优先 HTML
    const pref = detectClipboardTable('<table><tr><th>H1</th><th>H2</th></tr><tr><td>A</td><td>1</td></tr></table>', tsv)
    expect(pref?.source).toBe('html')
    expect(detectClipboardTable('<p>plain html</p>', tsv)?.source).toBe('tsv')
  })

  it('detectMissingLatexPackages 忽略注释并识别多包语法', () => {
    const tex = [
      '% \\usepackage{multirow}',
      '\\usepackage[utf8]{inputenc}',
      '\\usepackage{amsmath, booktabs}',
    ].join('\n')
    expect(detectMissingLatexPackages([tex], ['amsmath', 'booktabs', 'multirow'])).toEqual(['multirow'])
    expect(detectMissingLatexPackages([tex], ['amsmath', 'booktabs'])).toEqual([])
  })
})
