plugins { id("com.android.application") }

val version = Regex("\"version\": \"(\\d+)\\.(\\d+)\\.(\\d+)\"").find(rootDir.resolve("../../package.json").readText())!!.destructured.toList()

android {
    namespace = "tech.jar_medical.voice"
    compileSdk = 36
    defaultConfig {
        applicationId = "tech.jar_medical.voice"
        minSdk = 33 // the first version that lets an accessibility service write into text fields
        targetSdk = 36
        versionName = version.joinToString(".")
        versionCode = version.fold(0) { code, part -> code * 100 + part.toInt() }
    }
    buildFeatures { buildConfig = true }
    // Installable without a store. A store release needs its own key, which doesn't belong in this repository.
    buildTypes { release { signingConfig = signingConfigs.getByName("debug") } }
    sourceSets.getByName("main").assets.directories.add("../../www")
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
