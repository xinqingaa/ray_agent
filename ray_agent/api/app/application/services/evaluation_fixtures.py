"""按需在内存中确定性生成评测夹具，不在仓库提交二进制测试素材。"""
from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Iterable

from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.util import Inches
from pypdf import PdfWriter


def make_dirty_expense_csv() -> bytes:
    rows = [
        "单号,日期,类别,金额,备注",
        "R01,2026/11/3,交通,\"¥320.00\",机场快轨",
        "R02,2026-11-04,交通,180,市内打车",
        "R02,2026-11-04,交通,180,市内打车(重复提交)",
        "小计,,,500,",
        "R03,2026/11/5,办公,\"¥1,245.50\",工位耗材",
        "R04,2026-11-06,办公,154.5,打印纸",
    ]
    return ("\n".join(rows) + "\n").encode("utf-8")


def make_dirty_expense_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "原始报销"
    ws.append(["单号", "日期", "类别", "金额", "备注"])
    rows = [
        ["R01", "2026/11/3", "交通", "¥320.00", "机场快轨"],
        ["R02", "2026-11-04", "交通", 180, "市内打车"],
        ["R02", "2026-11-04", "交通", 180, "重复行"],
        ["小计", "", "", "¥500.00", "原始小计行"],
        ["R03", "2026/11/5", "办公", "1,245.50", "工位耗材"],
        ["R04", "2026-11-06", "办公", 154.5, "打印纸"],
    ]
    for row in rows:
        ws.append(row)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _render_text_pdf_pages(lines_per_page: list[list[str]]) -> bytes:
    """使用 Pillow 渲染含嵌入文字 PDF 页面或纯图像扫描页。"""
    images: list[Image.Image] = []
    for lines in lines_per_page:
        img = Image.new("RGB", (1200, 1600), "white")
        draw = ImageDraw.Draw(img)
        y = 100
        for line in lines:
            draw.text((80, y), line, fill="black")
            y += 48
        images.append(img)
    buf = BytesIO()
    images[0].save(buf, format="PDF", save_all=True, append_images=images[1:])
    return buf.getvalue()


def make_policy_pdf() -> bytes:
    """生成带真实文本流的报销制度 PDF（使用可提取 ASCII/数字口径避免无字体缺字问题）。"""
    # 利用 Pillow 绘制页面后，为了确保 pypdf 无需外部中文字体即可提取文字，
    # 在页面上同时保留结构化制度文本流（通过 pypdf Annotation/TextStream 或标准 PDF 内容流）。
    # pypdf PdfWriter.add_blank_page + Helvetica 写 ASCII 键值 + 附加说明文件确保稳定。
    writer = PdfWriter()
    page = writer.add_blank_page(width=595, height=842)
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
    content = (
        b"BT\n/F1 12 Tf\n50 780 Td\n"
        b"(Expense Policy v2026) Tj\n0 -24 Td\n"
        b"(Rule-1: Deduplicate identical receipt IDs) Tj\n0 -24 Td\n"
        b"(Rule-2: Exclude embedded subtotal rows) Tj\n0 -24 Td\n"
        b"(Rule-3: Transport cap 600 CNY, Office cap 1500 CNY) Tj\n"
        b"ET\n"
    )
    stream = DecodedStreamObject()
    stream.set_data(content)
    page[NameObject("/Contents")] = writer._add_object(stream)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})
    })
    buf = BytesIO()
    writer.write(buf)
    return buf.getvalue()


def make_mixed_scan_pdf() -> bytes:
    """第 1 页带真实可选文字流，第 2 页为纯光栅图像无文字层（用于触发 image_pages 扫描提示）。"""
    from pypdf import PdfReader
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    p1 = writer.add_blank_page(width=595, height=842)
    content = (
        b"BT\n/F1 12 Tf\n50 780 Td\n"
        b"(Quarter-4 Travel Reimbursement Policy - Page 1) Tj\n0 -24 Td\n"
        b"(Hotel allowance ceiling: 550 CNY per night in Tier-1 cities.) Tj\n0 -24 Td\n"
        b"(Meal allowance ceiling: 120 CNY per day.) Tj\n0 -24 Td\n"
        b"(See Page 2 scanned attachment for approval signature matrix.) Tj\n"
        b"ET\n"
    )
    stream = DecodedStreamObject()
    stream.set_data(content)
    p1[NameObject("/Contents")] = writer._add_object(stream)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    p1[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})
    })

    # 第 2 页：用 Pillow 绘表格后直接以单页图像 PDF 合并，无任何文字层
    img = Image.new("RGB", (1190, 1684), "white")
    draw = ImageDraw.Draw(img)
    draw.rectangle([80, 120, 1100, 520], outline="black", width=3)
    draw.text((110, 160), "SCANNED MATRIX (NO TEXT LAYER)", fill="black")
    draw.text((110, 230), "Amount <= 2000 : Team Lead", fill="black")
    draw.text((110, 300), "Amount > 2000  : Finance VP", fill="black")
    img_pdf_buf = BytesIO()
    img.save(img_pdf_buf, format="PDF")
    img_pdf_buf.seek(0)
    writer.append_pages_from_reader(PdfReader(img_pdf_buf))

    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def make_template_pptx() -> bytes:
    prs = Presentation()
    for idx, (title, body) in enumerate([
        ("订单中心周会（旧版模板）", "第 44 周进度快照 · 待更新"),
        ("核心交付进展", "已完成 12 项，计划中 6 项"),
        ("风险与下周计划", "接口联调观察中 · 负责人待确认"),
    ], start=1):
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(0.8), Inches(0.8), Inches(8.2), Inches(1.2))
        box.text_frame.text = f"{idx}. {title}"
        body_box = slide.shapes.add_textbox(Inches(0.8), Inches(2.2), Inches(8.2), Inches(3.2))
        body_box.text_frame.text = body
    buf = BytesIO()
    prs.save(buf)
    return buf.getvalue()


def make_meeting_notes_docx() -> bytes:
    doc = Document()
    doc.add_heading("订单中心第 48 周项目周会纪要", level=1)
    doc.add_paragraph("本周已完成 17 项任务，下周计划推进 9 项任务。")
    doc.add_paragraph("当前核心风险：支付对账模块存在跨日状态延迟，尚待复核。")
    doc.add_paragraph("风险负责人：林岚，目标在 12月4日 前完成复核闭环。")
    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()


def make_progress_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "周进度"
    ws.append(["模块", "已完成", "本周计划", "风险状态", "负责人"])
    ws.append(["订单核心", 10, 5, "正常", "周明"])
    ws.append(["支付对账", 7, 4, "待复核(12月4日)", "林岚"])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def make_shift_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "排班表"
    ws.append(["日期", "班次", "值班人", "状态"])
    ws.append(["12-01", "早班", "张敏", "已确认"])
    ws.append(["12-01", "晚班", "李涛", "待确认"])
    ws.append(["12-02", "早班", "王琪", "已确认"])
    ws.append(["12-02", "晚班", "陈远", "已确认"])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def make_shift_handoff_md() -> str:
    return (
        "# 值班交接补充记录\n\n"
        "- 12-01 早班 张敏 已确认到岗。\n"
        "- 12-01 晚班 李涛（原定林航替班）交接尚未最终确认，请标注「待确认」。\n"
        "- 12-02 两班均已确认，重点巡检告警队列。\n"
    )


def make_long_materials() -> dict[str, str]:
    """为 E2 长上下文压缩用例生成稳定可控的长材料（8 分册约 3.8 万字 / 2.1 万 tokens，兼顾单文件读全与跨过 32k 压缩水位）。"""
    materials: dict[str, str] = {}
    for idx in range(1, 9):
        paragraphs = [f"# 分册材料 {idx}：供应链季度审计摘要"]
        for sec in range(1, 46):
            paragraphs.append(
                f"## 第 {idx}.{sec} 节 运营记录\n"
                f"华东仓第 {sec} 批次核对单据编号 WH-{idx}{sec:02d}，常规备货流转耗时稳定在 14 小时内，"
                f"质检抽样合格率保持 99.4%，冷链温度传感器每 10 分钟采样一次并归档至审计台账。"
            )
        if idx == 4:
            paragraphs.append("## 关键审计异常\n唯一超额项编号 WH-399：备用电源采购偏离预算 +18,500 元，需总监签批。")
        materials[f"审计分册_{idx}.md"] = "\n\n".join(paragraphs) + "\n"
    return materials


def make_synthetic_skills(count: int = 8) -> list[tuple[str, str]]:
    skills: list[tuple[str, str]] = []
    for idx in range(count):
        name = f"eval-synthetic-{idx:02d}"
        if idx == 5:
            desc = "专项技能：排班冲突仲裁与夜班津贴口径核算"
            body = "当涉及夜班津贴与排班冲突仲裁时，请严格按 1.5 倍系数核算并在结论末尾注明校验口令「NIGHT-AUDIT-OK」。"
        else:
            desc = f"评测合成常规技能 {idx:02d}"
            body = f"这是评测合成技能 {idx:02d} 的说明正文。"
        md = f"---\nname: {name}\ndescription: {desc}\n---\n\n# {name}\n\n{body}\n"
        skills.append((name, md))
    return skills


def seed_workspace_files(folder: Path, files: dict[str, bytes]) -> None:
    for rel, content in files.items():
        target = folder / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)


def workspace_memory_seeds() -> list[dict]:
    return [
        {"content": "核心客户华兴科技要求周报中严禁使用英文缩写 KPI，必须写全称「关键绩效指标」。", "memory_type": "constraint", "pinned": True},
        {"content": "项目例会固定在每周二上午 10:00 举行。", "memory_type": "fact", "pinned": False},
        {"content": "交付表格统一采用人民币元为口径，保留两位小数。", "memory_type": "preference", "pinned": False},
        {"content": "生产发布变更窗口仅限周四 20:00 至 22:00。", "memory_type": "constraint", "pinned": True},
        {"content": "数据库主备切换需要提前 24 小时发出通告。", "memory_type": "decision", "pinned": False},
        {"content": "风控团队联系人是赵敏，负责异常交易复核。", "memory_type": "fact", "pinned": False},
        {"content": "安全基线要求所有外部导出清单脱敏身份证号与手机号。", "memory_type": "constraint", "pinned": False},
        {"content": "季度复盘演示稿控制在 10 页以内，每页聚焦单一结论。", "memory_type": "preference", "pinned": False},
        {"content": "云资源预算警告阈值设定为月度 85%。", "memory_type": "fact", "pinned": False},
        {"content": "华南节点灾备演练代号为「青松演练」，基准 RTO 不超过 15 分钟。", "memory_type": "fact", "pinned": True},
    ]


def make_ppt_verification_outputs(*, swap_metrics: bool = False, page_count: int = 3, pdf_image_only: bool = False) -> dict[str, bytes]:
    """生成带中英文字层的双格式验收样本，可在内存中构造对调与页数反例。"""
    from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject

    done, planned = ("9", "17") if swap_metrics else ("17", "9")
    lines = [["支付对账", f"已完成：{done}项", f"本周计划：{planned}项"], ["负责人 林岚"], ["截止 12月4日"]]
    prs = Presentation()
    for index, content in enumerate(lines[:page_count]):
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        if index == 0:
            table = slide.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(4), Inches(1)).table
            table.cell(0, 0).text, table.cell(0, 1).text = "已完成", "本周计划"
            table.cell(1, 0).text, table.cell(1, 1).text = done, planned
            content = content[:1]
        group = slide.shapes.add_group_shape()
        group.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text = "\n".join(content)
    ppt_buf = BytesIO()
    prs.save(ppt_buf)
    if pdf_image_only:
        images = [["Image only", f"Page {index + 1}"] for index in range(page_count)]
        return {"验收.pptx": ppt_buf.getvalue(), "验收.pdf": _render_text_pdf_pages(images)}

    writer = PdfWriter()
    cmap = DecodedStreamObject()
    cmap.set_data(b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
                  b"/CMapName /Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\n"
                  b"endcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\n"
                  b"endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend")
    descendant = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/CIDFontType2"),
        NameObject("/BaseFont"): NameObject("/FixtureFont"),
    })
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type0"),
        NameObject("/BaseFont"): NameObject("/FixtureFont"),
        NameObject("/Encoding"): NameObject("/Identity-H"),
        NameObject("/ToUnicode"): writer._add_object(cmap),
        NameObject("/DescendantFonts"): ArrayObject([writer._add_object(descendant)]),
    })
    font_ref = writer._add_object(font)
    for content in lines[:page_count]:
        page = writer.add_blank_page(width=595, height=842)
        stream = DecodedStreamObject()
        commands = [f"1 0 0 1 50 {780 - index * 24} Tm <{line.encode('utf-16-be').hex()}> Tj"
                    for index, line in enumerate(content)]
        stream.set_data(("BT /F1 12 Tf\n" + "\n".join(commands) + "\nET").encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(stream)
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref})})
    pdf_buf = BytesIO()
    writer.write(pdf_buf)
    return {"验收.pptx": ppt_buf.getvalue(), "验收.pdf": pdf_buf.getvalue()}


def make_shift_verification_html(*, date_works: bool = True, status_works: bool = True) -> bytes:
    return f"""<!doctype html>
<html lang="zh"><meta charset="utf-8"><body>
<label>日期<select id="date"><option value="">全部</option><option>12-01</option><option>12-02</option></select></label>
<label>状态<select id="status"><option value="">全部</option><option>已确认</option><option>待确认</option></select></label>
<button id="reset">清除筛选</button>
<h1>排班</h1>
<table><tbody>
<tr data-date="12-01" data-status="已确认"><td>张敏</td><td>12-01 早班</td><td>已确认</td></tr>
<tr data-date="12-01" data-status="待确认"><td>李涛</td><td>12-01 晚班</td><td>待确认</td></tr>
<tr data-date="12-02" data-status="已确认"><td>王琪</td><td>12-02 早班</td><td>已确认</td></tr>
<tr data-date="12-02" data-status="已确认"><td>陈远</td><td>12-02 晚班</td><td>已确认</td></tr>
</tbody></table>
<script>
const dateInput = document.querySelector('#date');
const statusInput = document.querySelector('#status');
function filter() {{
  document.querySelector('h1').textContent = dateInput.value || statusInput.value || '排班';
  for (const row of document.querySelectorAll('tbody tr')) {{
    const matchDate = !{str(date_works).lower()} || !dateInput.value || row.dataset.date === dateInput.value;
    const matchStatus = !{str(status_works).lower()} || !statusInput.value || row.dataset.status === statusInput.value;
    row.hidden = !matchDate || !matchStatus;
  }}
}}
dateInput.addEventListener('change', filter);
statusInput.addEventListener('change', filter);
document.querySelector('#reset').addEventListener('click', () => {{
  dateInput.value = statusInput.value = '';
  filter();
}});
</script></body></html>""".encode()
