'use strict'
// Keeps every view-once photo/video/voice note the bot receives (downloaded the moment it
// arrives) so `.vv` can still reveal it AFTER it has been opened — once opened, WhatsApp
// strips the media from the quoted message and it can no longer be downloaded.
const { extractViewOnce } = require('./utils')

const store = new Map()          // messageId -> { buf, mtype, mimetype, ptt, at }
const MAX_TOTAL = 80 * 1024 * 1024
const MAX_ONE = 30 * 1024 * 1024
const MAX_AGE = 12 * 3600 * 1000
let total = 0
const inflight = new Set()

function prune() {
    const now = Date.now()
    for (const [k, v] of store) {
        if (now - v.at > MAX_AGE || total > MAX_TOTAL) { total -= v.buf.length; store.delete(k) }
    }
}

async function cache(sock, msg) {
    try {
        if (!msg?.key?.id) return
        if (!msg.message) {
            // "Waiting for this message": WhatsApp delivered a stub without content. Ask the phone to resend it.
            // Also covers the "unavailable:view_once" case, which arrives with NO stub type (stub=-).
            if (!msg.key.fromMe && typeof sock.requestPlaceholderResend === 'function') {
                try {
                    const r = await sock.requestPlaceholderResend(msg.key)
                    console.log('[vv-cache] placeholder resend requested', msg.key.id, '->', typeof r === 'string' ? r : JSON.stringify(r)?.slice(0, 80))
                } catch (e) { console.log('[vv-cache] placeholder resend failed', msg.key.id, e?.message || e) }
            }
            return
        }
        if (store.has(msg.key.id) || inflight.has(msg.key.id)) return
        // Diagnostic: what does the bot actually receive for non-text messages? (first 40 per boot)
        try {
            const rk = Object.keys(msg.message?.ephemeralMessage?.message || msg.message || {})
            if (!rk.some(k => ['conversation', 'extendedTextMessage', 'reactionMessage', 'senderKeyDistributionMessage'].includes(k))) {
                const n0 = (msg.message?.ephemeralMessage?.message || msg.message)
                const in0 = n0?.viewOnceMessageV2?.message || n0?.viewOnceMessage?.message || n0?.viewOnceMessageV2Extension?.message || n0
                const t0 = Object.keys(in0 || {}).find(k => /Message$/.test(k) && k !== 'messageContextInfo')
                const rec = (global.__incRecent = global.__incRecent || [])
                rec.push(`${new Date().toISOString().slice(11, 19)} keys=${rk.join(',')} inner=${t0 || '-'} stub=${msg.messageStubType || '-'} voFlag=${!!in0?.[t0]?.viewOnce} mediaKey=${!!in0?.[t0]?.mediaKey} fromMe=${!!msg.key.fromMe} jid=${String(msg.key.remoteJid).slice(0, 14)}`)
                if (rec.length > 6) rec.shift()
            }
            if (!rk.some(k => ['conversation', 'extendedTextMessage', 'reactionMessage', 'senderKeyDistributionMessage'].includes(k)) && (global.__incSeen = (global.__incSeen || 0) + 1) <= 40) {
                const n = (msg.message?.ephemeralMessage?.message || msg.message)
                const inner = n?.viewOnceMessageV2?.message || n?.viewOnceMessage?.message || n?.viewOnceMessageV2Extension?.message || n
                const t = Object.keys(inner || {}).find(k => /Message$/.test(k) && k !== 'messageContextInfo')
                console.log(`[incoming] keys=${rk.join(',')} inner=${t || '-'} stub=${msg.messageStubType || '-'} viewOnceFlag=${!!inner?.[t]?.viewOnce} mediaKey=${!!inner?.[t]?.mediaKey} directPath=${!!inner?.[t]?.directPath} from=${msg.key.remoteJid}`)
            }
        } catch {}
        const root = msg.message?.ephemeralMessage?.message || msg.message?.deviceSentMessage?.message || msg.message
        const vMsg = extractViewOnce(root)
        if (!vMsg) {
            if (/viewOnce/i.test(JSON.stringify(Object.keys(root || {})))) console.log('[vv-cache] view-once message seen but unreadable, keys:', Object.keys(root).join(','))
            return
        }
        console.log('[vv-cache] view-once received', Object.keys(vMsg)[0], msg.key.id, 'hasMediaKey:', !!vMsg[Object.keys(vMsg)[0]]?.mediaKey, 'hasUrl:', !!(vMsg[Object.keys(vMsg)[0]]?.url || vMsg[Object.keys(vMsg)[0]]?.directPath))
        const mtype = Object.keys(vMsg)[0]
        const inner = vMsg[mtype]
        inflight.add(msg.key.id)
        if (inner?.fileLength && Number(inner.fileLength) > MAX_ONE) return
        const { downloadMediaMessage } = require('@neoxr/baileys')
        const silent = { level: 'silent', child: () => silent, info() {}, debug() {}, error() {}, warn() {}, trace() {} }
        const buf = await downloadMediaMessage({ message: vMsg, key: msg.key }, 'buffer', {}, { logger: silent, reuploadRequest: sock.updateMediaMessage })
        if (!buf?.length) return
        store.set(msg.key.id, { buf, mtype, mimetype: inner.mimetype, ptt: !!inner.ptt, caption: inner.caption || '', at: Date.now() })
        total += buf.length
        prune()
        console.log(`[vv-cache] stored ${mtype} ${msg.key.id} (${(buf.length / 1024) | 0} KB)`)
    } catch (e) { console.error('[vv-cache] failed:', e.message) }
    finally { inflight.delete(msg.key?.id) }
}

const get = id => store.get(id) || null

const size = () => store.size
module.exports = { cache, get, size }
