package tech.jar_medical.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/** Records speech into a WAV file: 16 kHz, mono, 16 bit. */
class Recorder(private val onLevel: (Float) -> Unit, private val onInterruption: () -> Unit) {
    private class Session(val file: File) {
        @Volatile var running = true
        var bytes = 0
        var peak = 0f
        lateinit var worker: Thread
    }
    private var session: Session? = null

    @SuppressLint("MissingPermission")
    fun start(file: File) {
        stop()
        val next = Session(file)
        val read: (ShortArray) -> Int
        val close: () -> Unit
        if (Testing.voice) {
            var t = 0
            read = { block -> Thread.sleep(50); block.indices.forEach { block[it] = (sin(t * 0.06) * 6000 * abs(sin(t / 5000.0))).toInt().toShort(); t++ }; block.size }
            close = {}
        } else {
            if (Core.context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) throw Problem("Microphone access is off.")
            val room = max(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), RATE) // half a second
            val microphone = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, room)
            val ok = microphone.state == AudioRecord.STATE_INITIALIZED && runCatching { microphone.startRecording() }.isSuccess
            if (!ok || microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                microphone.release()
                throw Problem("The microphone could not be started. Another app may be using it.")
            }
            read = { block -> microphone.read(block, 0, block.size) }
            close = { runCatching { microphone.stop() }; microphone.release() }
        }
        next.worker = thread(name = "recorder", priority = Thread.MAX_PRIORITY) { write(next, read, close) }
        session = next
    }

    private fun write(session: Session, read: (ShortArray) -> Int, close: () -> Unit) {
        val samples = ShortArray(800) // 50 ms
        val raw = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        try {
            RandomAccessFile(session.file, "rw").use { out ->
                out.setLength(0)
                writeHeader(out, 0)
                try {
                    while (session.running) {
                        val n = read(samples)
                        if (n <= 0) break
                        raw.clear()
                        raw.asShortBuffer().put(samples, 0, n)
                        out.write(raw.array(), 0, n * 2)
                        session.bytes += n * 2
                        val level = sqrt((0 until n).sumOf { samples[it].toDouble() * samples[it] } / n).toFloat() / 32768
                        session.peak = max(session.peak, level)
                        Core.main.post { onLevel(level) }
                    }
                } finally { writeHeader(out, session.bytes) }
            }
        } catch (error: IOException) {
            Log.w("JARVoice", "The recording could not be written", error) // the storage is full
        } finally { close() }
        // Android took the microphone away, or the storage is full. What was said so far is kept.
        if (session.running) Core.main.post { if (this.session === session) onInterruption() }
    }

    private fun writeHeader(out: RandomAccessFile, bytes: Int) {
        val head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        head.put("RIFF".toByteArray()).putInt(36 + bytes).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
        head.putInt(RATE).putInt(RATE * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes)
        out.seek(0)
        out.write(head.array())
    }

    fun stop(): JSONObject {
        val last = session ?: return JSONObject().put("durationMs", 0).put("peak", 0)
        session = null
        last.running = false
        last.worker.join(1000)
        return JSONObject().put("durationMs", last.bytes / (RATE / 500)).put("peak", last.peak.toDouble())
    }

    private companion object { const val RATE = 16_000 }
}
