//! The one bridge to the app. With the `mock` feature it answers from invented data instead, so the screens run in a
//! browser.
use serde::Serialize;
use serde::de::DeserializeOwned;

#[cfg(not(feature = "mock"))]
mod bridge {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = ["window", "__TAURI__", "core"], js_name = invoke, catch)]
        pub async fn invoke_raw(command: &str, args: JsValue) -> Result<JsValue, JsValue>;
    }
}

#[cfg(not(feature = "mock"))]
pub async fn invoke<R: DeserializeOwned>(command: &str, args: impl Serialize) -> Result<R, String> {
    let args = serde_wasm_bindgen::to_value(&args).map_err(|e| e.to_string())?;
    let value = bridge::invoke_raw(command, args)
        .await
        .map_err(|e| e.as_string().unwrap_or_else(|| "the app did not answer".into()))?;
    serde_wasm_bindgen::from_value(value).map_err(|e| e.to_string())
}

#[cfg(feature = "mock")]
pub async fn invoke<R: DeserializeOwned>(command: &str, args: impl Serialize) -> Result<R, String> {
    let args = serde_json::to_value(&args).map_err(|e| e.to_string())?;
    let value = crate::mock::call(command, args).await?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}
