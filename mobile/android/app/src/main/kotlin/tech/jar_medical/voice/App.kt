package tech.jar_medical.voice

import android.app.Application

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Core.context = this
    }
}
