from __future__ import annotations

import re
from pathlib import Path

from fpdf import FPDF

ROOT_DIR = Path(__file__).resolve().parents[2]
MD_PATH = ROOT_DIR / "AGENT_HANDOVER.md"
PDF_PATH = ROOT_DIR / "AGENT_HANDOVER.pdf"


def _latin1_safe(text: str) -> str:
    replacements = {
        "\u2014": "--",
        "\u2013": "-",
        "\u2192": "->",
        "\u2026": "...",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u00b7": "|",
        "\u251c": "|--",
        "\u2514": "`--",
        "\u2502": "|",
        "\u2500": "-",
        "\u2022": "*",
    }
    out = text
    for src, dst in replacements.items():
        out = out.replace(src, dst)
    return out.encode("latin-1", errors="replace").decode("latin-1")


class HandoverPDF(FPDF):
    def header(self) -> None:
        if self.page_no() == 1:
            return
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(82, 98, 93)
        self.cell(0, 6, "ClassHelper -- Agent Handover", align="L")
        self.ln(7)

    def footer(self) -> None:
        self.set_y(-13)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(82, 98, 93)
        self.cell(0, 8, f"Page {self.page_no()}/{{nb}}", align="C")


def _strip_inline_md(line: str) -> str:
    cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", line)
    cleaned = re.sub(r"`([^`]+)`", r"\1", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
    return _latin1_safe(cleaned)


def export_markdown_to_pdf(md_path: Path = MD_PATH, pdf_path: Path = PDF_PATH) -> Path:
    raw = md_path.read_text(encoding="utf-8")
    lines = raw.splitlines()

    pdf = HandoverPDF(orientation="P", unit="mm", format="A4")
    pdf.alias_nb_pages()
    pdf.set_margins(15, 15, 15)
    pdf.set_auto_page_break(auto=True, margin=16)
    pdf.add_page()

    in_code = False
    code_lines: list[str] = []

    def flush_code_block() -> None:
        nonlocal code_lines
        if not code_lines:
            return
        pdf.set_fill_color(238, 241, 236)
        pdf.set_draw_color(217, 224, 219)
        pdf.set_text_color(20, 33, 29)
        pdf.set_font("Courier", "", 6.7)
        block_text = "\n".join(_latin1_safe(c) for c in code_lines)
        pdf.multi_cell(pdf.epw, 3.8, block_text, border=1, fill=True, padding=2.5, align="L")
        pdf.ln(3)
        code_lines = []

    for raw_line in lines:
        stripped = raw_line.strip()

        if stripped.startswith("```"):
            if in_code:
                flush_code_block()
                in_code = False
            else:
                in_code = True
            continue

        if in_code:
            code_lines.append(raw_line)
            continue

        if not stripped:
            pdf.ln(2)
            continue

        if stripped == "---":
            pdf.set_draw_color(217, 224, 219)
            y = pdf.get_y()
            pdf.line(pdf.l_margin, y, pdf.w - pdf.r_margin, y)
            pdf.ln(4)
            continue

        if raw_line.startswith("# "):
            title = _strip_inline_md(raw_line[2:].strip())
            pdf.set_fill_color(15, 107, 84)
            pdf.set_text_color(255, 255, 255)
            pdf.set_font("Helvetica", "B", 16)
            pdf.multi_cell(pdf.epw, 10, f"  {title}", fill=True)
            pdf.ln(4)
            continue

        if raw_line.startswith("## "):
            heading = _strip_inline_md(raw_line[3:].strip())
            pdf.ln(2)
            pdf.set_text_color(15, 107, 84)
            pdf.set_font("Helvetica", "B", 12)
            pdf.multi_cell(pdf.epw, 6.5, heading)
            pdf.set_draw_color(15, 107, 84)
            y = pdf.get_y()
            pdf.line(pdf.l_margin, y, pdf.l_margin + 35, y)
            pdf.ln(2.5)
            continue

        if raw_line.startswith("### "):
            sub = _strip_inline_md(raw_line[4:].strip())
            pdf.set_text_color(20, 33, 29)
            pdf.set_font("Helvetica", "B", 10.5)
            pdf.multi_cell(pdf.epw, 5.5, sub)
            pdf.ln(1)
            continue

        bullet_match = re.match(r"^(\s*)([-*]|\d+\.)\s+(.*)$", raw_line)
        if bullet_match:
            indent_spaces = len(bullet_match.group(1))
            marker = "*" if bullet_match.group(2) in {"-", "*"} else bullet_match.group(2)
            content = _strip_inline_md(bullet_match.group(3))
            left_offset = min(14, (indent_spaces // 2) * 5)
            pdf.set_x(pdf.l_margin + left_offset)
            pdf.set_text_color(20, 33, 29)
            pdf.set_font("Helvetica", "", 9.5)
            pdf.multi_cell(pdf.epw - left_offset, 5.0, f"{marker} {content}", align="L")
            pdf.ln(0.5)
            continue

        pdf.set_text_color(20, 33, 29)
        pdf.set_font("Helvetica", "", 9.5)
        pdf.multi_cell(pdf.epw, 5.0, _strip_inline_md(stripped), align="L")
        pdf.ln(1)

    flush_code_block()
    pdf.output(str(pdf_path))
    return pdf_path


if __name__ == "__main__":
    out = export_markdown_to_pdf()
    print(f"Generated PDF: {out} ({out.stat().st_size} bytes)")
