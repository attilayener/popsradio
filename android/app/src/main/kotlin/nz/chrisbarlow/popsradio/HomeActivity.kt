package nz.chrisbarlow.popsradio

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Toast

/**
 * The R1's home screen until the hack day: two big buttons, our radio and Zello
 * (the fallback). It replaces Olauncher, and is the first step towards the R1
 * showing only our screens (kiosk mode, after the hack day).
 *
 * Make it the home app:  adb shell cmd role add-role-holder android.app.role.HOME nz.chrisbarlow.popsradio 0
 * Settings and the power menu stay in Quick Settings (swipe down twice).
 */
class HomeActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(0x1C, 0x1C, 0x1C))
            setPadding(24, 24, 24, 24)
        }
        root.addView(bigButton("Pop's Radio", Color.rgb(0xE8, 0x6A, 0x1C)) {
            startActivity(Intent(this, MainActivity::class.java))
        }, weighted(3f))
        root.addView(bigButton("Zello", Color.rgb(0x44, 0x44, 0x44)) {
            val zello = packageManager.getLaunchIntentForPackage(ZELLO)
            if (zello != null) startActivity(zello)
            else Toast.makeText(this, "Zello isn't installed", Toast.LENGTH_SHORT).show()
        }, weighted(2f).apply { topMargin = 24 })
        setContentView(root)
    }

    // Home is the bottom of the stack: Back does nothing here.
    @Deprecated("Activity.onBackPressed is fine on a plain Activity")
    override fun onBackPressed() = Unit

    private fun bigButton(label: String, colour: Int, onTap: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 30f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(Color.WHITE)
        gravity = Gravity.CENTER
        background = GradientDrawable().apply { setColor(colour); cornerRadius = 36f }
        setOnClickListener { onTap() }
    }

    private fun weighted(weight: Float) =
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, weight)

    companion object {
        const val ZELLO = "com.loudtalks"
    }
}
