// Keep catalog order stable: the PDF workspace uses these indexes for tool actions and favorites.
export const pdfToolCatalog=`Merge PDF|Combine multiple PDFs into one file.|combine|1
Split PDF|Save each page as a separate PDF.|scissors|1
Compress PDF|Reduce file size with image compression.|minimize-2|4
Edit PDF|Click existing text to change or delete it.|file-pen-line|2
PDF to JPG|Export pages as high-quality images.|image|3
JPG to PDF|Turn photos into a PDF document.|file-image|3
Sign PDF|Draw and place your signature.|signature|2
Rotate PDF|Turn selected pages by 90° or more.|rotate-cw|1
Organize PDF|Reorder, repeat or select pages.|layout-grid|1
Remove pages|Delete selected pages from a PDF.|trash-2|1
Extract pages|Save a page range as one document.|files|1
Watermark|Stamp text across selected pages.|droplets|2
Page numbers|Choose position, color and starting number.|hash|2
Crop PDF|Hide margins using a crop box.|crop|2
PDF to PNG|Export lossless page images.|image-down|3
PDF to text|Extract selectable text into a TXT file.|file-text|3
Text to PDF|Create a PDF from a plain text file.|type|3
PNG to PDF|Combine PNG or JPEG images.|images|3
Reverse PDF|Flip the page sequence.|arrow-down-up|1
Duplicate pages|Repeat selected pages in place.|copy|1
Insert blank page|Add an empty sheet after a page.|file-plus|1
Flatten forms|Make filled form fields permanent.|layers|4
PDF details|Inspect page sizes and metadata.|info|4
Edit metadata|Inspect and revise descriptive properties.|tags|2
Clear metadata|Clear descriptive fields while recording a revision.|eraser|4
Grayscale|Render pages in black and white tones.|contrast|4
Rasterize PDF|Turn pages into fixed images.|scan|4
Resize PDF|Fit pages onto A4 or US Letter.|maximize|1
Add image|Place a JPEG or PNG on a page.|image-plus|2
Highlight|Highlight a region with your chosen color.|highlighter|2
Redact area|Mask one area on one page and export an image-only copy.|square|4
PDF to WebP|Create compact web images.|globe|3
Extract form data|Download basic field values as JSON.|list|4
Fill form|Update text fields and checkboxes.|clipboard-pen|2
Interleave PDFs|Alternate pages from two documents.|shuffle|1
Odd pages|Keep only odd-numbered pages.|book-open|1
Even pages|Keep only even-numbered pages.|book|1
Split by range|Create a PDF per comma-separated range.|split|1
PDF to HTML|Save extracted text as a web page.|code|3
OCR PDF|Recognize English scans into text.|scan-text|3
PDF to Word|Export extracted text as a DOCX file.|file-output|3
Word to PDF|Convert plain DOCX text, not the original layout.|file-input|3
Compare PDFs|Compare extracted text by page, not images or layout.|columns-2|4
PDF to CSV|Export page and line text for spreadsheets.|table|3
Add attachment|Embed another file inside a PDF.|paperclip|2
Extract attachments|Save embedded files as a ZIP.|archive|4
Protect PDF|Require a password with AES-256 encryption.|lock|4
Unlock PDF|Open with your password and export a flat copy.|lock-open|4
Digital signature|Sign with an RSA certificate and private key.|file-check|2
PDF to Word · layout|Keep the page design as images in DOCX.|file-image|3
PDF to PowerPoint|Create slides from full-page images.|presentation|3
Layout DOCX to PDF|Recover page images from ToolsHub layout exports.|file-input|3
Add text|Place a new text label on a page.|type|2`.split('\n').map(x=>x.split('|'))

export const pdfToolSlug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '')
