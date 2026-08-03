package com.seekcustomer.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.*
import androidx.lifecycle.lifecycleScope
import com.seekcustomer.app.data.TokenStore
import com.seekcustomer.app.ui.LoginScreen
import com.seekcustomer.app.ui.MainScreen
import com.seekcustomer.app.ui.theme.SeekCustomerTheme
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        setContent {
            SeekCustomerTheme {
                var isLoggedIn by remember { mutableStateOf(false) }
                var loading by remember { mutableStateOf(true) }

                LaunchedEffect(Unit) {
                    // 启动时把 token/baseUrl 载入内存缓存
                    TokenStore.loadCache(applicationContext)
                    val token = TokenStore.tokenFlow(applicationContext).first()
                    isLoggedIn = token.isNotEmpty()
                    loading = false
                }

                Surface(color = MaterialTheme.colorScheme.background) {
                    if (loading) {
                        androidx.compose.material3.CircularProgressIndicator()
                    } else if (isLoggedIn) {
                        MainScreen(
                            onLogout = {
                                lifecycleScope.launch { TokenStore.logout(applicationContext) }
                                isLoggedIn = false
                            }
                        )
                    } else {
                        LoginScreen(onLoginSuccess = { isLoggedIn = true })
                    }
                }
            }
        }
    }
}
