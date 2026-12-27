fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    #[cfg(all(feature = "desktop-eq", target_os = "macos"))]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/soloist/equalizer/macos.mm");
        cc::Build::new()
            .cpp(true)
            .std("c++17")
            .flag("-fobjc-arc")
            .file("src/soloist/equalizer/macos.mm")
            .compile("bside_audio");
        for framework in ["Foundation", "CoreAudio", "AudioToolbox"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
