package nz.chrisbarlow.popsradio

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel

/**
 * The pairing screen (#208, RFC 0003): what a Radio with no Channels shows, never added or
 * removed. The Pairing code as two groups of three and as a QR code, and "Ask an Admin to
 * add this Radio". It covers the radio screen while it's up.
 */
class PairingScreen(
    context: Context,
    /** The QR code's side in px: [QR_PX] on the R1, larger on a phone (#429). */
    private val qrPx: Int = QR_PX,
) : LinearLayout(context) {
    private val code = TextView(context).apply {
        textSize = 44f
        typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        setTextColor(Color.WHITE)
        gravity = Gravity.CENTER
        letterSpacing = 0.05f
    }
    private val qr = ImageView(context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
    private val note = TextView(context).apply {
        textSize = 13f
        setTextColor(Color.argb(0xAA, 0xFF, 0xFF, 0xFF))
        gravity = Gravity.CENTER
        maxLines = 2
    }
    private var shownQr: String? = null

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setBackgroundColor(Color.rgb(0x22, 0x22, 0x22))
        setPadding(16, 24, 16, 16)
        isClickable = true // nothing under it is pressed through it
        val wrap = LayoutParams.WRAP_CONTENT
        val full = LayoutParams.MATCH_PARENT
        addView(TextView(context).apply {
            text = "Pair this Radio"
            textSize = 16f
            setTextColor(Color.argb(0xCC, 0xFF, 0xFF, 0xFF))
            gravity = Gravity.CENTER
        }, LayoutParams(full, wrap))
        addView(code, LayoutParams(full, wrap).apply { topMargin = 8 })
        addView(qr, LayoutParams(qrPx, qrPx).apply { topMargin = 12 })
        addView(TextView(context).apply {
            text = "Ask an Admin to add this Radio"
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }, LayoutParams(full, wrap).apply { topMargin = 16 })
        addView(note, LayoutParams(full, wrap).apply { topMargin = 8 })
        waiting()
    }

    /** No code yet: asking the service for one. */
    fun waiting() {
        code.text = "··· ···"
        note.text = "Getting a Pairing code…"
    }

    /** Shows the code and its QR code. True if it's a new code. */
    fun show(c: RadioLink.Pair.Waiting): Boolean {
        code.text = RadioLink.showCode(c.code)
        note.text = ""
        if (c.qr == shownQr) return false
        qr.setImageBitmap(qrBitmap(c.qr, qrPx))
        shownQr = c.qr
        return true
    }

    /** Something went wrong, such as no answer from the service. The code stays up if there is one. */
    fun problem(why: String) {
        note.text = why
    }

    companion object {
        /** The QR code's side on the R1's 480 px wide screen. */
        const val QR_PX = 260

        /** [text] as a QR code, level M, black on white with its 4-module quiet zone, [size] px square. */
        fun qrBitmap(text: String, size: Int): Bitmap {
            val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 4))
            val px = IntArray(m.width * m.height) { if (m[it % m.width, it / m.width]) Color.BLACK else Color.WHITE }
            return Bitmap.createBitmap(px, m.width, m.height, Bitmap.Config.ARGB_8888)
        }
    }
}
