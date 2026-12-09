"""生成用于丛书分册验收的 EPUB 夹具（20 章，解压文本约 10MB，压缩后很小）。

用法：python scripts/make_epub_series_fixture.py [输出路径]
默认输出：验收证据/epub-series-fixture.epub
"""
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

small = '--small' in sys.argv
out = Path(sys.argv[1]) if len(sys.argv) > 1 and not str(sys.argv[1]).startswith('--') else Path('验收证据/epub-small-fixture.epub' if small else '验收证据/epub-series-fixture.epub')
out.parent.mkdir(parents=True, exist_ok=True)

N = 2 if small else 20
manifests = []
spine = []
nav = []
with ZipFile(out, 'w', ZIP_DEFLATED) as z:
    z.writestr('mimetype', 'application/epub+zip', compress_type=0)
    z.writestr(
        'META-INF/container.xml',
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
        '</rootfiles></container>',
    )
    for i in range(N):
        name = f'text{i:05d}.html'
        manifests.append(f'<item id="c{i}" href="{name}" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="c{i}"/>')
        nav.append(f'<li><a href="{name}">第 {i + 1} 章</a></li>')
        paragraph = 'This is a paragraph of the Oxford Bookworms series used for stress testing. ' * (100 if small else 7000)
        z.writestr(
            f'OEBPS/{name}',
            f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml">'
            f'<head><title>第 {i + 1} 章</title></head><body><h1>第 {i + 1} 章</h1>'
            f'<p>{paragraph}</p></body></html>',
        )
    z.writestr(
        'OEBPS/content.opf',
        '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" '
        'unique-identifier="id"><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">'
        'Bookworms stress fixture</dc:title></metadata><manifest>'
        + ''.join(manifests)
        + '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>'
        + '<spine toc="ncx">'
        + ''.join(spine)
        + '</spine></package>',
    )
    z.writestr(
        'OEBPS/toc.ncx',
        '<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
        '<docTitle><text>Bookworms stress fixture</text></docTitle><navMap>'
        + ''.join(
            f'<navPoint id="n{i}"><navLabel><text>第 {i + 1} 章</text></navLabel>'
            f'<content src="text{i:05d}.html"/></navPoint>'
            for i in range(N)
        )
        + '</navMap></ncx>',
    )

print(out.resolve(), out.stat().st_size, 'bytes compressed')
