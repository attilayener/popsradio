import java.util.Properties

plugins {
    id("com.android.application")
}

// The shared test token (hack-day shortcut, see docs/protocol.md) comes from the
// gitignored secrets.properties, so it never lands in the repo.
val secrets = Properties().apply {
    val f = rootProject.file("secrets.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "nz.chrisbarlow.popsradio"
    compileSdk = 37

    defaultConfig {
        applicationId = "nz.chrisbarlow.popsradio"
        minSdk = 29
        targetSdk = 37
        versionCode = 1
        versionName = "0.1-skeleton"
        buildConfigField("String", "SERVICE_URL", "\"wss://pops-api.chrisbarlow.nz\"")
        buildConfigField("String", "TEST_TOKEN", "\"${secrets.getProperty("popsradio.token", "")}\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // Ed25519 for the Radio key (#208, RFC 0003): the R1's Keystore (Keymaster 4.1) and
    // Android 14's own providers have none, so Bouncy Castle's lightweight API signs.
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    // The pairing screen's QR code (#208).
    implementation("com.google.zxing:core:3.5.3")
    testImplementation("junit:junit:4.13.2")
    // The real org.json, so control messages can be read in the JVM tests (Android's is a stub there).
    testImplementation("org.json:json:20240303")
}
