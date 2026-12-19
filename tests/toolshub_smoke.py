from pathlib import Path
from reportlab.pdfgen import canvas
from playwright.sync_api import sync_playwright,expect
from subprocess import check_output
import os
from tempfile import TemporaryDirectory
from PIL import Image, ImageDraw, ImageFont
temp=TemporaryDirectory(prefix='toolshub-smoke-');tmp=Path(temp.name)
for name,msg in [('one','ORIGINAL WORDS'),('two','SECOND PAGE'),('ocr','TOOLS HUB OCR TEST')]:
 p=canvas.Canvas(str(tmp/(name+'.pdf')),pagesize=(500,300));p.setFont('Helvetica',28);p.drawString(40,168,msg);p.save()
scan=Image.new('RGB',(1000,600),'white');ImageDraw.Draw(scan).text((52,146),'TOOLS HUB OCR TEST',font=ImageFont.truetype('DejaVuSans.ttf',52),fill='black');scan.save(tmp/'ocr.pdf','PDF')
base=os.environ.get('TOOLSHUB_URL','http://127.0.0.1:4141')
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_BINARY'),args=['--no-sandbox','--disable-dev-shm-usage'])
 tab=b.new_page(accept_downloads=True); tab.set_default_timeout(16000)
 errors=[]; network=[];tab.on('pageerror',lambda e: errors.append(str(e)));tab.on('request',lambda req: network.append(req))
 def open_path(path):
  r=tab.goto(base+path,wait_until='domcontentloaded');assert r.status==200,(path,r.status)
 def tool(slug,title):
  open_path('/tools/pdf-tools?tool='+slug);f=tab.frame_locator('iframe[title="ToolsHub PDF Tools"]');expect(f.locator('#title')).to_have_text(title);return f
 for path in ['/','/tools','/tools/image-format-converter','/tools/image-compressor','/tools/qr-code-generator','/tools/password-generator','/tools/universal-unit-converter','/sitemap.xml']:
  open_path(path)
 open_path('/tools?search=qr%20code')
 expect(tab.get_by_role('main').get_by_role('heading',name='QR code generator')).to_be_visible()
 expect(tab.get_by_role('main').get_by_role('heading',name='Edit PDF')).to_have_count(0)
 print('PASS existing routes, directory query and filter',flush=True)
 open_path('/tools/pdf-tools'); f=tab.frame_locator('iframe'); cards=f.locator('#grid .card > button:first-child'); expect(cards).to_have_count(50)
 for i in range(50):
  label=cards.nth(i).locator('h3').inner_text(); cards.nth(i).click(); expect(f.locator('#title')).to_have_text(label); expect(f.locator('#pickLabel')).to_be_visible(); f.locator('#close').click(); expect(f.locator('#modal')).not_to_be_visible()
 print('PASS all 50 exposed tools open and close',flush=True)
 f=tool('merge-pdf','Merge PDF'); f.locator('#pick').set_input_files([tmp/'one.pdf',tmp/'two.pdf'])
 f.locator('#go').click()
 with tab.expect_download() as dl: f.locator('#out a').click()
 merged=tmp/'merged.pdf';dl.value.save_as(merged);s=check_output(['pdftotext',str(merged),'-'],text=True);assert 'ORIGINAL WORDS' in s and 'SECOND PAGE' in s and s.index('ORIGINAL')<s.index('SECOND')
 print('PASS merge output and order',flush=True)
 f=tool('edit-pdf','Edit PDF'); f.locator('#pick').set_input_files(tmp/'one.pdf');f.locator('.textTarget').first.click()
 f.locator('#paper textarea, #paper input').fill('UPDATED WORDS');f.locator('#apply').click();expect(f.locator('#summary')).to_contain_text('1 change')
 with tab.expect_download() as dl: f.locator('#finish').click()
 edited=tmp/'edited.pdf';dl.value.save_as(edited);s=check_output(['pdftotext',str(edited),'-'],text=True);assert 'UPDATED WORDS' in s and 'ORIGINAL WORDS' not in s,s
 print('PASS actual PDF text replacement and download',flush=True)
 f=tool('ocr-pdf','OCR PDF');f.locator('#pick').set_input_files(tmp/'ocr.pdf')
 f.locator('#go').click()
 with tab.expect_download(timeout=90000) as dl: f.locator('#out a').click(timeout=85000)
 ocr=tmp/'ocr.txt'; dl.value.save_as(ocr);assert 'TOOLS HUB OCR TEST' in ocr.read_text(),ocr.read_text()
 print('PASS actual browser OCR of a raster scan using the self-hosted language model',flush=True)
 tab.set_viewport_size({'width':390,'height':844});open_path('/tools');expect(tab.get_by_label('Search tools',exact=True)).to_be_visible();assert tab.evaluate('document.documentElement.scrollWidth <= innerWidth')
 f=tool('edit-pdf','Edit PDF');expect(f.locator('#pickLabel')).to_be_visible()
 assert not errors,errors
 assert not [req.url for req in network if req.method in ('POST','PUT','PATCH')], [(r.method,r.url) for r in network if r.method not in ('GET','HEAD')]
 print('PASS mobile layout/deep link, no runtime errors or uploads',flush=True)
