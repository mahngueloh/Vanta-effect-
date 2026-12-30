'use strict'
// Helpers for plugins/viewonce.js (.vv / .vv2).
//   1) the copy the bot saved the moment the view-once arrived (lib/viewOnceCache) — the only
//      thing that still works after the message has been opened;
//   2) a direct download from the quoted message, when it still carries its media keys.
const cache = require('./viewOnceCache')

const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'audioMessage']


const asBuf = (r) => {
    if (!r) return null
    if (Buffer.isBuffer(r)) return r
    if (r instanceof Uint8Array) return Buffer.from(r)
    for (const k of ['buffer', 'buf', 'data', 'media', 'file']) if (Buffer.isBuffer(r[k]) || r[k] instanceof Uint8Array) return Buffer.from(r[k])
    return null
}

async function viaLibrary(ctx, mtype) {
    const sock = global.__sock
    if (!sock || typeof sock.downloadViewOnce !== 'function') return null
    const chat = global.__vvChat
    const id = ctx?.stanzaId
    try { console.log('[vv] library stats:', JSON.stringify(sock.viewOnceStats?.() ?? null).slice(0, 300)) } catch {}
    const key = { id, remoteJid: chat, participant: ctx?.participant, fromMe: false }
    const attempts = [
        ['id', () => sock.downloadViewOnce(id)],
        ['{id,remoteJid}', () => sock.downloadViewOnce({ id, remoteJid: chat })],
        ['key', () => sock.downloadViewOnce(key)],
        ['{key}', () => sock.downloadViewOnce({ key })],
        ['{key,message}', () => sock.downloadViewOnce({ key, message: ctx?.quotedMessage })],
        ['quotedMessage', () => sock.downloadViewOnce(ctx?.quotedMessage)],
    ]
    for (const [name, fn] of attempts) {
        try {
            const r = await fn()
            const buf = asBuf(r)
            console.log(`[vv] library downloadViewOnce(${name}) -> ${buf ? 'Buffer ' + buf.length : (r == null ? String(r) : typeof r + ' keys=' + Object.keys(r).join(','))}`)
            if (buf && buf.length > 500) {
                const mt = (r && (r.mtype || r.type)) || mtype || ((r && /video/.test(r.mimetype || '')) ? 'videoMessage' : /audio/.test(r?.mimetype || '') ? 'audioMessage' : 'imageMessage')
                return { buffer: buf, mtype: /^(image|video|audio)Message$/.test(mt) ? mt : (/video/.test(mt) ? 'videoMessage' : /audio/.test(mt) ? 'audioMessage' : 'imageMessage'), caption: '👁️ View-once revealed' }
            }
        } catch (e) { console.log(`[vv] library downloadViewOnce(${name}) failed: ${String(e.message || e).slice(0, 120)}`) }
    }
    return null
}

// quoted → { actualMsg, mtype }  (the inner media message and its type)
function unwrapViewOnce(quoted) {
    const q = quoted?.ephemeralMessage?.message || quoted || {}
    const inner = q.viewOnceMessageV2?.message || q.viewOnceMessageV2Extension?.message || q.viewOnceMessage?.message || q
    const mtype = MEDIA_TYPES.find(t => inner?.[t]) || null
    return { actualMsg: inner || {}, mtype }
}

const silent = { level: 'silent', child: () => silent, info() {}, debug() {}, error() {}, warn() {}, trace() {} }

// → { buffer, mtype, caption } or null
async function getViewOnceMedia(ctx, actualMsg, mtype) {
    const hit = ctx?.stanzaId ? cache.get(ctx.stanzaId) : null
    console.log(`[vv] stanzaId=${ctx?.stanzaId} cached=${!!hit} cacheSize=${cache.size()}`)
    if (hit) return { buffer: hit.buf, mtype: hit.mtype, caption: '👁️ View-once revealed' }
    // The savage-baileys library has its own view-once cache/download API — try it before giving up.
    const lib = await viaLibrary(ctx, mtype)
    if (lib) return lib
    if (!mtype) return null
    const node = actualMsg[mtype]
    if (!node || !(node.mediaKey && (node.directPath || node.url))) return null
    try {
        const { downloadMediaMessage } = require('@neoxr/baileys')
        const buffer = await downloadMediaMessage({ message: { [mtype]: node }, key: { id: ctx?.stanzaId } }, 'buffer', {}, { logger: silent, reuploadRequest: global.__sock?.updateMediaMessage })
        return buffer?.length ? { buffer, mtype, caption: '👁️ View-once revealed' } : null
    } catch (e) {
        console.log('[vv] direct download failed:', e.message)
        return null
    }
}

function logNoKey(cmd, message, ctx, node) {
    console.log(`[${cmd}] raw stanzas from WhatsApp: ` + ((global.__rawRecent || []).join(' || ') || 'NONE'))
    console.log(`[${cmd}] last 10 incoming of ANY kind: ` + ((global.__allRecent || []).join(' || ') || 'NONE'))
    console.log(`[${cmd}] recent non-text arrivals: ` + ((global.__incRecent || []).join(' || ') || 'NONE since boot'))
    try {
        const q = ctx?.quotedMessage || {}
        console.log(`[${cmd}] quoted keys=${Object.keys(q).join(',')} node keys=${Object.keys(node || {}).join(',')} viewOnce=${node?.viewOnce} fileLength=${node?.fileLength} thumb=${!!(node?.jpegThumbnail || node?.thumbnail)}`)
    } catch {}
    console.log(`[${cmd}] no media available — stanzaId=${ctx?.stanzaId} hasMediaKey=${!!node?.mediaKey} hasUrl=${!!(node?.url || node?.directPath)} cacheSize=${cache.size()}`)
}

const NO_KEY_TEXT = '❌ The bot never received this view-once\'s content (WhatsApp only hands it over while the bot is online).\nAsk the sender to send it again, then reply *.vv* right away.'

module.exports = { unwrapViewOnce, getViewOnceMedia, logNoKey, NO_KEY_TEXT }
