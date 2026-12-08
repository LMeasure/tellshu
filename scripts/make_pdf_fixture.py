"""生成最小 PDF 验收夹具（不依赖第三方库，真实可被 pdf.js 解析）。

用法：python scripts/make_pdf_fixture.py [输出目录]
默认输出：验收证据/
  - pdf-fixture.pdf       两页，含真实文本（测提取 / 搜索 / 划线）
  - pdf-fixture-scan.pdf  一页，只有矢量图形无文本（测导入时自动 OCR）
"""
import sys
from pathlib import Path

out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('验收证据')
out_dir.mkdir(parents=True, exist_ok=True)


def build_pdf(streams: list[bytes]) -> bytes:
    n = len(streams)
    page_numbers = list(range(3, 3 + n))
    content_numbers = list(range(3 + n, 3 + 2 * n))
    font_id = 3 + 2 * n

    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids ['
        + b' '.join(b'%d 0 R' % p for p in page_numbers)
        + b'] /Count %d >>' % n,
    ]
    for i in range(n):
        objects.append(
            b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
            b'/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>'
            % (font_id, content_numbers[i])
        )
    for stream in streams:
        objects.append(b'<< /Length %d >>\nstream\n' % len(stream) + stream + b'endstream')
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')

    buf = bytearray(b'%PDF-1.4\n')
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(buf))
        buf += b'%d 0 obj\n' % i + body + b'\nendobj\n'
    xref_at = len(buf)
    buf += b'xref\n0 %d\n' % (len(objects) + 1)
    buf += b'0000000000 65535 f \n'
    for off in offsets:
        buf += b'%010d 00000 n \n' % off
    buf += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (
        len(objects) + 1,
        xref_at,
    )
    return bytes(buf)


text_pdf = build_pdf([
    b'BT /F1 24 Tf 72 700 Td (Hello PDF world) Tj ET\n',
    b'BT /F1 24 Tf 72 700 Td (Second page content) Tj ET\n',
])
# 只有矢量图形、没有任何文本绘制指令：pdf.js 提取为空串，触发导入时自动 OCR
scan_pdf = build_pdf([
    b'q 0.85 0.85 0.85 rg 72 620 468 120 re f Q\n'
    b'q 0.4 0.6 0.4 rg 100 650 300 20 re f Q\n'
])

(out_dir / 'pdf-fixture.pdf').write_bytes(text_pdf)
(out_dir / 'pdf-fixture-scan.pdf').write_bytes(scan_pdf)
print((out_dir / 'pdf-fixture.pdf').resolve())
print((out_dir / 'pdf-fixture-scan.pdf').resolve())
