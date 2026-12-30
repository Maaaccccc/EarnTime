import java.util.Properties

plugins {
    id("com.android.application")
}

// Release signing: point EARNTIME_SIGNING (or -Pearntime.signing) at a properties file with
// storeFile, storePassword, keyAlias, keyPassword. Keep it out of the repo.
val signingFile = (findProperty("earntime.signing") as String?) ?: System.getenv("EARNTIME_SIGNING")
val signingProps = signingFile?.let { f -> Properties().apply { file(f).inputStream().use { load(it) } } }

android {
    namespace = "com.earntime.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.earntime.app"
        minSdk = 28
        targetSdk = 36
        versionCode = 11
        versionName = "0.4.7"
    }

    signingConfigs {
        if (signingProps != null) create("release") {
            storeFile = file(signingProps.getProperty("storeFile"))
            storePassword = signingProps.getProperty("storePassword")
            keyAlias = signingProps.getProperty("keyAlias")
            keyPassword = signingProps.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
