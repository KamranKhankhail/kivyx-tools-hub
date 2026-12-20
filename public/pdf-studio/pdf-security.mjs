// PDF Standard Security Handler (V=5, R=6) and detached CMS signatures.
// All processing stays in this module and the browser's Web Crypto implementation.
const check = (ok, message) => { if (!ok)
    throw Error(message); };
const bytes = (...parts) => { const a = parts.map(p => typeof p === 'string' ? new TextEncoder().encode(p) : typeof p === 'number' ? Uint8Array.of(p) : new Uint8Array(p)), out = new Uint8Array(a.reduce((s, p) => s + p.length, 0)); let pos = 0; for (const p of a) {
    out.set(p, pos);
    pos += p.length;
} return out; };
const random = n => crypto.getRandomValues(new Uint8Array(n)), hex = a => Array.from(a, x => x.toString(16).padStart(2, '0')).join(''), digest = async (a, n = 256) => new Uint8Array(await crypto.subtle.digest('SHA-' + n, a));
async function aes(k, iv, data, pad = false) {
    let key = await crypto.subtle.importKey('raw', k, 'AES-CBC', false, ['encrypt']), encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, data));
    return pad ? encrypted : encrypted.slice(0, data.length);
}
async function hash6(pass, salt, u) {
    let k = await digest(bytes(pass, salt, u));
    for (let i = 1;; i++) {
        const part = bytes(pass, k, u), block = new Uint8Array(part.length * 64);
        for (let b = 0; b < 64; b++)
            block.set(part, b * part.length);
        const enc = await aes(k.slice(0, 16), k.slice(16, 32), block);
        k = await digest(enc, [256, 384, 512][enc.slice(0, 16).reduce((x, y) => x + y, 0) % 3]);
        if (i >= 64 && enc.at(-1) <= i - 32)
            return k.slice(0, 32);
    }
}
function unsignedOnly(d) { const { PDFName, PDFDict } = PDFLib; for (let [, o] of d.context.enumerateIndirectObjects())
    if (o instanceof PDFDict)
        check(!o.has(PDFName.of('ByteRange')), 'This file has a signature. Use an unsigned original.'); }
export async function protect(d, password) {
    check(/^[\x20-\x7e]{10,127}$/.test(password), 'Use 10-127 printable ASCII characters.');
    unsignedOnly(d);
    const { PDFHexString: H, PDFString: S, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFName: N, PDFDocument } = PDFLib;
    d = await PDFDocument.load(await d.save({ useObjectStreams: false, updateFieldAppearances: false }), { updateMetadata: false });
    const ctx = d.context, key = random(32), zero = new Uint8Array(16), str = b => H.of(hex(b));
    async function pair(p, u = new Uint8Array()) { let v = random(8), s = random(8); return [str(bytes(await hash6(p, v, u), v, s)), str(await aes(await hash6(p, s, u), zero, key))]; }
    let [U, UE] = await pair(bytes(password)), [O, OE] = await pair(random(32), U.asBytes());
    let Perms = str(await aes(key, zero, bytes(252, 255, 255, 255, 255, 255, 255, 255, 'Tadb', random(4))));
    async function encrypt(b) { let iv = random(16); return bytes(iv, await aes(key, iv, b, true)); }
    async function walk(o, depth = 0) {
        check(!(PDFLib.PDFInvalidObject && o instanceof PDFLib.PDFInvalidObject), "Invalid PDF object. No output written.");
        check(depth < 150, 'Unsupported object nesting.');
        if (o instanceof H || o instanceof S)
            return str(await encrypt(o.asBytes()));
        if (o instanceof PDFStream) {
            await walk(o.dict, depth + 1);
            return PDFRawStream.of(o.dict, await encrypt(o.getContents()));
        }
        if (o instanceof PDFDict)
            for (let [k, v] of o.entries())
                o.set(k, await walk(v, depth + 1));
        if (o instanceof PDFArray)
            for (let k = 0; k < o.size(); k++)
                o.set(k, await walk(o.get(k), depth + 1));
        return o;
    }
    d.catalog.set(N.of('Version'), N.of('2.0'));
    for (let [ref, o] of ctx.enumerateIndirectObjects())
        ctx.assign(ref, await walk(o));
    ctx.trailerInfo.ID = ctx.obj([str(random(16)), str(random(16))]);
    ctx.trailerInfo.Encrypt = ctx.register(ctx.obj({ Filter: 'Standard', V: 5, R: 6, Length: 256, P: -4, U, UE, O, OE, Perms, EncryptMetadata: true, CF: { StdCF: { CFM: 'AESV3', AuthEvent: 'DocOpen', Length: 32 } }, StmF: 'StdCF', StrF: 'StdCF' }));
    return d.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
}
const der = (tag, ...items) => { let v = bytes(...items), n = v.length; check(n < 65536, 'Certificate too large.'); return bytes(tag, n < 128 ? [n] : n < 256 ? [129, n] : [130, n >> 8, n & 255], v); }, seq = (...a) => der(48, ...a), setDER = (...a) => der(49, ...a);
// Read the certificate fields needed for issuer/serial and the RSA public key.
function parts(buf) {
    let pos = 0;
    function read() {
        const start = pos;
        pos++;
        let n = buf[pos++];
        if (n >= 128) {
            let count = n - 128;
            check(count > 0 && count <= 3, 'Invalid certificate.');
            n = 0;
            while (count--)
                n = n * 256 + buf[pos++];
        }
        const head = pos;
        pos += n;
        check(pos <= buf.length, 'Invalid certificate.');
        return { all: buf.slice(start, pos), head };
    }
    let root = read(), end = pos;
    pos = root.head;
    let a = [];
    while (pos < end)
        a.push(read().all);
    return a;
}
function pem(s, type) {
    const begin = '-----BEGIN ' + type + '-----', end = '-----END ' + type + '-----';
    s = s.trim();
    check(s.startsWith(begin) && s.endsWith(end) && s.indexOf(end) === s.length - end.length, 'Expected one PEM ' + type + ' block.');
    return Uint8Array.from(atob(s.slice(begin.length, -end.length).trim()), c => c.charCodeAt(0));
}
export async function signDoc(d, certText, keyText) {
    unsignedOnly(d);
    const cert = pem(certText, 'CERTIFICATE'), t = parts(parts(cert)[0]), offset = t[0][0] === 160 ? 1 : 0;
    const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, priv = await crypto.subtle.importKey('pkcs8', pem(keyText, 'PRIVATE KEY'), alg, false, ['sign']), pub = await crypto.subtle.importKey('spki', t[offset + 5], alg, false, ['verify']);
    check(priv.algorithm.modulusLength >= 2048, 'Use RSA 2048 bits or larger.');
    const { PDFName: N, PDFString: S, PDFHexString: H, PDFNumber: Num } = PDFLib, ctx = d.context, form = d.getForm().acroForm, page = d.getPage(0);
    // Reserve space before serializing. The signed byte ranges exclude only Contents.
    const marker = String(1000000000 + random(4).reduce((s, b) => s * 256 + b, 0) % 900000000), slot = hex(random(16384));
    let sig = ctx.register(ctx.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, +marker, +marker, +marker], Contents: H.of(slot), M: S.fromDate(new Date()) }));
    let widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: S.of('ToolsHubSignature' + marker), V: sig, Rect: [0, 0, 0, 0], F: 132, P: page.ref }));
    form.addField(widget);
    form.dict.set(N.of('SigFlags'), Num.of(3));
    page.node.addAnnot(widget);
    let data = await d.save({ useObjectStreams: false, updateFieldAppearances: false }), txt = new TextDecoder('latin1').decode(data), a = txt.indexOf('<' + slot + '>'), b = a + slot.length + 2, m = txt.indexOf(marker + ' ' + marker + ' ' + marker);
    check(a > 0 && m > 0 && b <= data.length && m === txt.lastIndexOf(marker + ' ' + marker + ' ' + marker), 'Could not reserve signature space.');
    data.set(bytes([a, b, data.length - b].map(x => String(x).padStart(10, '0')).join(' ')), m);
    let payload = bytes(data.slice(0, a), data.slice(b)), sigBytes = await crypto.subtle.sign(alg, priv, payload);
    check(await crypto.subtle.verify(alg, pub, sigBytes, payload), 'Certificate and private key do not match.');
    let ver = der(2, 1), sha = seq(der(6, [96, 134, 72, 1, 101, 3, 4, 2, 1]), der(5)), pkcs = [42, 134, 72, 134, 247, 13, 1], oid = (...v) => der(6, pkcs, ...v);
    let signer = seq(ver, seq(t[offset + 2], t[offset]), sha, seq(oid(1, 1), der(5)), der(4, sigBytes));
    let cms = seq(oid(7, 2), der(160, seq(ver, setDER(sha), seq(oid(7, 1)), der(160, cert), setDER(signer))));
    check(cms.length <= slot.length / 2, 'Signature too large.');
    data.set(bytes(hex(cms).padEnd(slot.length, '0')), a + 1);
    return data;
}
