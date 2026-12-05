use tauri::{AppHandle, command, Runtime};

use crate::{GoogleAuthExt, Result};
use crate::models::*;

#[command]
pub(crate) async fn get_google_id_token<R: Runtime>(
    app: AppHandle<R>,
    payload: GoogleIdTokenRequest,
) -> Result<GoogleIdTokenResponse> {
    app.google_auth().get_google_id_token(payload)
}
