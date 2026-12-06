import java.util.Base64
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

// The phone's release key (#431), from the environment only: the release workflow
// (.github/workflows/android-phone-release.yml) sets these from GitHub secrets. Without
// all four there is no release signing config, so debug builds, here and in CI, are as
// before, and a release build comes out unsigned. The keystore is decoded to a temp file,
// owner-only and deleted when Gradle exits: build with --no-daemon --no-configuration-cache,
// so neither a daemon nor the configuration cache keeps it or its passwords.
val releaseKey: Map<String, String>? = listOf(
    "ANDROID_KEYSTORE_B64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD",
).associateWith { System.getenv(it).orEmpty() }.takeIf { env -> env.values.all { it.isNotBlank() } }

val releaseKeystore: File? = releaseKey?.let { env ->
    File.createTempFile("popsradio-release-", ".jks").apply {
        setReadable(false, false); setReadable(true, true)
        setWritable(false, false); setWritable(true, true)
        deleteOnExit()
        writeBytes(Base64.getMimeDecoder().decode(env.getValue("ANDROID_KEYSTORE_B64")))
    }
}

android {
    namespace = "nz.chrisbarlow.popsradio"
    compileSdk = 37

    defaultConfig {
        applicationId = "nz.chrisbarlow.popsradio"
        minSdk = 29
        targetSdk = 37
        // The release workflow numbers each release by its run (-Ppopsradio.versionCode=<n>),
        // so a newer APK installs over an older one.
        versionCode = (findProperty("popsradio.versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("popsradio.versionName") as String?) ?: "0.1-skeleton"
        buildConfigField("String", "SERVICE_URL", "\"wss://pops-api.chrisbarlow.nz\"")
        // Where the phone signs in (#435, docs/protocol.md "Signing In"): behind the Access app
        // "Pop's Radio sign-in", on the site's host. The R1 never signs in.
        buildConfigField("String", "SIGN_IN_URL", "\"https://popsradio.chrisbarlow.nz/radio/sign-in\"")
    }

    signingConfigs {
        if (releaseKey != null && releaseKeystore != null) {
            create("release") {
                storeFile = releaseKeystore
                storePassword = releaseKey.getValue("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = releaseKey.getValue("ANDROID_KEY_ALIAS")
                keyPassword = releaseKey.getValue("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            // TEMPORARY(hack day): the shared test token, in debug builds only.
            buildConfigField("String", "TEST_TOKEN", "\"${secrets.getProperty("popsradio.token", "")}\"")
        }
        release {
            // A release APK is public (#431), so it never carries the test token: the phone
            // signs every request with its Radio key.
            buildConfigField("String", "TEST_TOKEN", "\"\"")
        }
    }

    // One codebase, two flavours (#427, #428). Both keep the same application id, so
    // installed R1s keep their Radio keys. Shared code is in src/main; each flavour's own
    // screens and service are in src/r1 or src/phone.
    flavorDimensions += "hardware"
    productFlavors {
        // The R1: its wheel, side button, home screen and 480×640 radio face.
        create("r1") { dimension = "hardware" }
        // An ordinary Android phone.
        create("phone") {
            dimension = "hardware"
            // Its release builds only (#431): the debug build type keeps the debug key. The
            // R1 is never built for release, so it has no release key.
            signingConfig = signingConfigs.findByName("release")
        }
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
