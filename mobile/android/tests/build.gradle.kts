plugins { id("com.android.test") }

/** Drives the installed app from outside, see Driver.kt. */
android {
    namespace = "tech.jar_medical.voice.tests"
    compileSdk = 36
    defaultConfig {
        minSdk = 33
        targetSdk = 36
        testInstrumentationRunner = "tech.jar_medical.voice.tests.Driver"
    }
    targetProjectPath = ":app"
    experimentalProperties["android.experimental.self-instrumenting"] = true
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
