package app.softlyforward.plugins.googleauth

import android.app.Activity
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke

@InvokeArg
class GoogleIdTokenArgs {
  lateinit var webClientId: String
}

@TauriPlugin
class GoogleAuthPlugin(private val activity: Activity): Plugin(activity) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    @Command
    fun getGoogleIdToken(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(GoogleIdTokenArgs::class.java)
        } catch (error: Exception) {
            invoke.reject("Google sign-in configuration is invalid.", "invalid_config", error)
            return
        }

        if (args.webClientId.isBlank()) {
            invoke.reject("Google sign-in is not configured for this app.", "invalid_config")
            return
        }

        scope.launch {
            try {
                val googleIdOption = GetGoogleIdOption.Builder()
                    .setFilterByAuthorizedAccounts(false)
                    .setServerClientId(args.webClientId)
                    .setAutoSelectEnabled(false)
                    .build()
                val request = GetCredentialRequest.Builder()
                    .addCredentialOption(googleIdOption)
                    .build()
                val result = CredentialManager.create(activity).getCredential(activity, request)
                val credential = result.credential
                if (credential !is CustomCredential || credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                    invoke.reject("Google did not return a supported sign-in credential.", "unsupported_credential")
                    return@launch
                }
                val idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken
                val response = JSObject()
                response.put("idToken", idToken)
                invoke.resolve(response)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Google sign-in was cancelled or could not finish.", "google_sign_in_failed", error)
            }
        }
    }
}
