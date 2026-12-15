import io, sys as _s; _s.stdout = io.TextIOWrapper(_s.stdout.buffer, encoding="utf-8")
import zipfile, re, sys, glob, os
from lxml import etree
path = sys.argv[1]
z = zipfile.ZipFile(path)
for n in z.namelist():
    if n.endswith('.xml') or n.endswith('.rels'):
        etree.fromstring(z.read(n))
x = z.read('word/document.xml').decode('utf8')
t = re.sub(r'</w:p>', '\n', x)
t = re.sub(r'<m:oMath>.*?</m:oMath>', lambda m: '⟦' + re.sub(r'<[^>]+>', '', m.group(0)) + '⟧', t)
t = re.sub(r'<[^>]+>', '', t)
if len(sys.argv) > 2:
    print(t[:int(sys.argv[2])])
print('well-formed;', len(z.namelist()), 'parts;', x.count('<w:p>') + x.count('<w:p '), 'paragraphs;', x.count('<m:oMath>'), 'equations;', x.count('<w:tbl>'), 'tables;', x.count('<w:drawing>'), 'figures')
# schema check of the main document, when the skill's schemas are there
sk = glob.glob(os.path.expanduser('~/.claude/skills/synced/*/docx/scripts/office/schemas/**/wml.xsd'), recursive=True)
if sk:
    try:
        schema = etree.XMLSchema(etree.parse(sk[0]))
        doc = etree.fromstring(z.read('word/document.xml'))
        ok = schema.validate(doc)
        print('schema:', 'valid' if ok else [str(e)[:220] for e in list(schema.error_log)[:6]])
    except Exception as e:
        print('schema check not run:', str(e)[:200])
