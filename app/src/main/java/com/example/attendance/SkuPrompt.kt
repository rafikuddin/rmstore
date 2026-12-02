package com.example.attendance

import android.Manifest
import android.content.DialogInterface
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.location.Geocoder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.InputFilter
import android.text.InputType
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

/**
 * The SKU pop-up (the mid day sales update). On a working day, in the submit time the admin chose (Admin Panel > SKU > Submit time; 1:00 PM to 2:00 PM until
 * an admin changes it; Bangladesh time), a person who has marked attendance and whose team leader has SKUs
 * (Admin Panel > SKU) gets a pop-up with one number box for every SKU. It is compulsory: it cannot be closed (no Cancel, Back does nothing) until the
 * values are sent, or until the submit time is over. The values go to the server together with the phone's live GPS location; without a location nothing is sent and the
 * person is told to turn on GPS. The server decides everything again (the time, the day, the SKUs, once a day); the phone only asks and shows.
 */
object SkuPrompt {
    private const val PERMISSION_CODE = 7421
    private const val THROTTLE_MS = 15_000L
    private const val HOURS_REFRESH_MS = 10 * 60_000L      // a safety net: the Home and Attendance answers carry the hours (see learn), but if they did not, the server is asked again after this long

    // The hours the server last told us (1 PM to 2 PM until it says otherwise). The server decides every time; these only save needless requests.
    private var openHour = 13
    private var closeHour = 14
    private var hoursAt = 0L

    private var checking = false
    private var checkingAt = 0L
    private var lastCheckAt = 0L
    private var dialog: AlertDialog? = null
    private var owner: AppCompatActivity? = null
    private var cleanup: (() -> Unit)? = null

    /** Only digits and one dot can be typed; Bengali digits are turned into 0-9 (the server reads 0-9 only). */
    private val numberFilter = InputFilter { source, _, _, _, _, _ ->
        val sb = StringBuilder()
        for (ch in source) {
            if ((ch in '0'..'9') || ch == '.') sb.append(ch)
            else if (ch in '০'..'৯') sb.append('0' + (ch - '০'))
        }
        sb.toString()
    }

    /**
     * The Home and Attendance answers carry the submit time ("sku": openHour, closeHour), so a change an admin makes is known the next time either screen
     * opens. Call this with that part of the answer before [maybeAsk].
     */
    fun learn(sku: JSONObject?) {
        if (sku == null) return
        val o = sku.optInt("openHour", -1)
        val c = sku.optInt("closeHour", -1)
        if (o in 0..23 && c in 1..24 && o < c) { openHour = o; closeHour = c; hoursAt = SystemClock.elapsedRealtime() }
    }

    /**
     * True inside the submit time on the clock of Bangladesh (the phone's own time zone does not matter). The hours come from the server's last answer;
     * before the first answer, and again after a few minutes without one, the server is asked in any case, because an admin may have changed them.
     */
    private fun inWindow(): Boolean {
        val stale = hoursAt == 0L || SystemClock.elapsedRealtime() - hoursAt > HOURS_REFRESH_MS
        if (stale) return true
        val h = Calendar.getInstance(TimeZone.getTimeZone("Asia/Dhaka")).get(Calendar.HOUR_OF_DAY)
        return h >= openHour && h < closeHour
    }

    /** A question to the server is on its way. (If its answer never comes back, for instance when the sign-in ended, this clears itself after 90 seconds instead of blocking the pop-up for good.) */
    private fun isChecking(): Boolean = checking && SystemClock.elapsedRealtime() - checkingAt < 90_000L

    private fun isShowing(): Boolean {
        val d = dialog ?: return false
        val o = owner ?: return false
        return d.isShowing && !o.isFinishing && !o.isDestroyed
    }

    /** The next check asks the server at once (used right after the attendance was sent). */
    fun resetThrottle() { lastCheckAt = 0L }

    /**
     * Call this when today's attendance is known (Home and Attendance). It does nothing outside the submit time; inside it asks the server whether the
     * pop-up must show (working day, attendance marked, SKUs set for the team leader, not sent yet) and shows it.
     */
    fun maybeAsk(act: AppCompatActivity) {
        if (act.isFinishing || act.isDestroyed || isChecking() || isShowing() || !inWindow()) return
        val now = SystemClock.elapsedRealtime()
        if (lastCheckAt != 0L && now - lastCheckAt < THROTTLE_MS) return
        lastCheckAt = now
        checking = true
        checkingAt = now
        act.api(JSONObject().put("action", "skuToday")) { res, _ ->
            checking = false
            if (res != null) {                                   // learn the hours the admin chose (an older server sends none: 1 PM to 2 PM)
                val o = res.optInt("openHour", 13)
                val c = res.optInt("closeHour", 14)
                if (o in 0..23 && c in 1..24 && o < c) { openHour = o; closeHour = c }
                hoursAt = SystemClock.elapsedRealtime()
            }
            if (res == null || !res.optBoolean("show") || act.isFinishing || act.isDestroyed) return@api
            val skus = res.optJSONArray("skus") ?: return@api
            if (skus.length() == 0 || isShowing()) return@api
            show(act, skus, res.optString("leader"), res.optInt("secondsLeft", 3600), res.optString("window", "1:00 PM to 2:00 PM"))
        }
    }

    /**
     * The MDS menu (bottom bar and side menu): asks the server now and opens the form, or says why it cannot open (not the time yet, a day off, no SKUs for you,
     * already sent, attendance not marked). Unlike the automatic pop-up this one can be closed; the automatic pop-up comes back until the update is sent.
     */
    fun openFromMenu(act: AppCompatActivity) {
        if (act.isFinishing || act.isDestroyed || isShowing()) return
        if (isChecking()) { act.oToast("Checking… one moment."); return }
        checking = true
        checkingAt = SystemClock.elapsedRealtime()
        lastCheckAt = checkingAt
        act.api(JSONObject().put("action", "skuToday")) { res, err ->
            checking = false
            if (act.isFinishing || act.isDestroyed) return@api
            if (res == null) { tell(act, err ?: "Could not reach the server. Check your internet and try again.", false); return@api }
            learn(res)
            val skus = res.optJSONArray("skus")
            if (res.optBoolean("show") && skus != null && skus.length() > 0) {
                if (!isShowing()) show(act, skus, res.optString("leader"), res.optInt("secondsLeft", 3600), res.optString("window", "1:00 PM to 2:00 PM"), true)
                return@api
            }
            val window = res.optString("window", "1:00 PM to 2:00 PM")
            val text = when (res.optString("reason")) {
                "closed" -> "The Mid day sales update can be sent only between $window (Bangladesh time). It is not open now."
                "off" -> "Today is a day off (Friday or a holiday), so no Mid day sales update is needed."
                "none" -> "There are no SKUs to fill in for you. Your team leader has no SKUs yet: ask your admin (Admin Panel > SKU)."
                "done" -> "✅ You already sent today's Mid day sales update" + res.optString("doneTime").let { if (it.isEmpty()) "." else " ($it)." }
                "noAttendance" -> "Mark your attendance first, then open MDS again."
                else -> "The Mid day sales update is not available now."
            }
            tell(act, text, res.optString("reason") == "noAttendance")
        }
    }

    private fun tell(act: AppCompatActivity, text: String, offerAttendance: Boolean) {
        val b = AlertDialog.Builder(act).setTitle("📦 MDS · Mid day sales update").setMessage(text).setPositiveButton("OK", null)
        if (offerAttendance && act !is AttendanceActivity) b.setNeutralButton("Mark attendance") { _, _ ->
            act.startActivity(Intent(act, AttendanceActivity::class.java))
            if (act !is MainActivity) act.finish()
        }
        b.show()
    }

    private fun show(act: AppCompatActivity, skus: JSONArray, leader: String, secondsLeft: Int, window: String, closable: Boolean = false) {
        cleanup?.invoke()
        val handler = Handler(Looper.getMainLooper())
        val ids = ArrayList<String>()
        val inputs = ArrayList<EditText>()

        val col = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; setPadding(act.dp(20), act.dp(8), act.dp(20), 0) }
        col.addView(TextView(act).apply {
            text = "Enter today's value for every SKU" + (if (leader.isNotEmpty()) " of $leader's team" else "") +
                ".\n\n📍 Your live location is saved with it, so keep GPS ON." + (if (closable) "" else " This is required: it cannot be closed until it is sent.")
            textSize = 14f
        })
        val left = TextView(act).apply { textSize = 14f; setTypeface(null, Typeface.BOLD); setPadding(0, act.dp(10), 0, 0) }
        col.addView(left)
        for (i in 0 until skus.length()) {
            val o = skus.optJSONObject(i) ?: continue
            ids.add(o.optString("id"))
            col.addView(TextView(act).apply {
                text = o.optString("name"); textSize = 16f; setTypeface(null, Typeface.BOLD); setPadding(0, act.dp(14), 0, 0)
            })
            val et = EditText(act).apply {
                hint = "Value (0 if none)"
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
                filters = arrayOf<InputFilter>(numberFilter, InputFilter.LengthFilter(14))
            }
            inputs.add(et)
            col.addView(et)
        }
        val say = TextView(act).apply { textSize = 14f; setPadding(0, act.dp(14), 0, act.dp(6)) }
        col.addView(say)
        fun message(text: String, color: String) { say.text = text; say.setTextColor(Pal.c(color)) }

        val dlg = AlertDialog.Builder(act).setTitle("📦 SKU values ($window)")
            .setView(ScrollView(act).apply { addView(col) })
            .setCancelable(closable)
            .setPositiveButton("Submit", null)
            .setNeutralButton("GPS settings", null)
            .apply { if (closable) setNegativeButton("Close", null) }
            .create()
        dlg.setCanceledOnTouchOutside(false)
        dlg.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        var locHandle: LiveLocation.Handle? = null
        var busy = false
        fun stopAll() {
            locHandle?.cancel()
            locHandle = null
            handler.removeCallbacksAndMessages(null)
        }
        dlg.setOnDismissListener {
            stopAll()
            if (dialog === dlg) { dialog = null; owner = null; cleanup = null }
        }
        cleanup = {
            try { if (dlg.isShowing) dlg.dismiss() } catch (e: Exception) { }
            stopAll()
        }
        dialog = dlg
        owner = act
        dlg.show()

        val submit = dlg.getButton(DialogInterface.BUTTON_POSITIVE)
        val settingsBtn = dlg.getButton(DialogInterface.BUTTON_NEUTRAL)

        fun unlock(label: String) {
            busy = false
            submit.isEnabled = true
            submit.text = label
            inputs.forEach { it.isEnabled = true }
        }
        fun finishWith(text: String) { act.oToast(text); dlg.dismiss() }

        // The time left: counted down on the screen; when the submit time is over the pop-up goes away by itself (nothing is sent after the window).
        val endAt = SystemClock.elapsedRealtime() + (if (secondsLeft > 0) secondsLeft else 3600) * 1000L
        val ticker = object : Runnable {
            override fun run() {
                if (!dlg.isShowing) return
                val remain = (endAt - SystemClock.elapsedRealtime()) / 1000L
                if (remain <= 0L) { finishWith("The SKU time is over ($window). Nothing was sent."); return }
                left.text = String.format(Locale.US, "⏱ Time left: %d:%02d", remain / 60L, remain % 60L)
                handler.postDelayed(this, 1000L)
            }
        }
        handler.post(ticker)

        settingsBtn.setOnClickListener {
            try { act.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }
            catch (e: Exception) { act.oToast("Open Settings > Location and turn it on.") }
        }

        // The values and the place are sent together. The server says no to anything wrong; some answers mean there is nothing more to do (time over, already sent).
        fun send(values: JSONArray, lat: Double, lng: Double, addr: String) {
            if (!dlg.isShowing) return
            val body = JSONObject().put("action", "skuSubmit").put("values", values)
                .put("lat", lat).put("lng", lng).put("mock", false).put("address", addr)
            act.api(body) { res, err ->
                if (!dlg.isShowing) return@api
                if (res != null) {
                    finishWith("✅ SKU values saved with your location.")
                } else {
                    val e = err ?: "Could not send. Please try again."
                    unlock("Submit")
                    val over = listOf("only between", "time is over", "day off", "already sent", "Mark your attendance first", "no SKUs", "locked for your account")
                        .any { e.contains(it, ignoreCase = true) }
                    if (over) finishWith(e) else message("❌ $e", "#DC2626")
                }
            }
        }

        submit.setOnClickListener {
            if (busy) return@setOnClickListener
            val values = JSONArray()
            for (i in inputs.indices) {
                var txt = inputs[i].text.toString().trim().trimEnd('.')
                if (txt.startsWith(".")) txt = "0$txt"
                if (txt.isEmpty() || txt.toDoubleOrNull() == null) {
                    inputs[i].error = "Enter a number (0 if none)"
                    inputs[i].requestFocus()
                    return@setOnClickListener
                }
                values.put(JSONObject().put("id", ids[i]).put("value", txt))
            }
            if (ContextCompat.checkSelfPermission(act, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(act, arrayOf(Manifest.permission.ACCESS_FINE_LOCATION), PERMISSION_CODE)
                message("📍 Allow Location for this app, then tap Submit again. Nothing is sent without your location.", "#D97706")
                return@setOnClickListener
            }
            busy = true
            submit.isEnabled = false
            inputs.forEach { it.isEnabled = false }
            message(LiveLocation.waitingText(0), "#D97706")
            locHandle = LiveLocation.start(
                act,
                onProgress = { sec -> message(LiveLocation.waitingText(sec), "#D97706") },
                onFail = { why ->
                    locHandle = null
                    unlock("Retry")
                    message("📍 Turn on GPS, then tap Retry. Your values are not sent without your location.\n\n$why", "#DC2626")
                },
                onFix = { loc ->
                    locHandle = null
                    if (isMockLocation(loc)) {
                        unlock("Retry")
                        message("⚠️ A fake / mock location was detected. Turn off any fake-GPS app, then tap Retry.", "#DC2626")
                    } else {
                        message("📤 Sending…", "#D97706")
                        val lat = loc.latitude
                        val lng = loc.longitude
                        Thread {
                            val addr = try {
                                @Suppress("DEPRECATION")
                                Geocoder(act, Locale.getDefault()).getFromLocation(lat, lng, 1)?.firstOrNull()?.getAddressLine(0) ?: "Address unavailable"
                            } catch (e: Exception) { "Address unavailable" }
                            act.runOnUiThread { send(values, lat, lng, addr) }
                        }.start()
                    }
                }
            )
        }
    }
}
