package com.seekcustomer.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.TokenStore
import com.seekcustomer.app.model.ApiResponse
import com.seekcustomer.app.ui.theme.GradientBluePurple
import kotlinx.coroutines.launch

@Composable
fun LoginScreen(onLoginSuccess: () -> Unit) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(Color(0xFF4F6BFF), Color(0xFF8B5CF6), Color(0xFFEC4899))
                )
            )
    ) {
        // 顶部装饰圆
        Box(modifier = Modifier.align(Alignment.TopStart).offset(x = (-40).dp, y = (-40).dp).size(180.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.08f)))
        Box(modifier = Modifier.align(Alignment.BottomEnd).offset(x = 40.dp, y = 60.dp).size(160.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.06f)))

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Box(
                modifier = Modifier
                    .size(80.dp)
                    .clip(RoundedCornerShape(22.dp))
                    .background(Color.White.copy(alpha = 0.2f)),
                contentAlignment = Alignment.Center
            ) {
                Text("🔍", fontSize = 40.sp)
            }
            Spacer(Modifier.height(16.dp))
            Text("奇宓AI平台", fontSize = 30.sp, fontWeight = FontWeight.Bold, color = Color.White)
            Spacer(Modifier.height(4.dp))
            Text("抖音 / 小红书 自动化运营助手", fontSize = 13.sp, color = Color.White.copy(alpha = 0.85f))
            Spacer(Modifier.height(32.dp))

            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                elevation = CardDefaults.cardElevation(defaultElevation = 8.dp),
                shape = RoundedCornerShape(24.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(20.dp)) {
                    OutlinedTextField(
                        value = username,
                        onValueChange = { username = it },
                        label = { Text("用户名") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(Modifier.height(12.dp))

                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("密码") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(Modifier.height(16.dp))

                    if (error != null) {
                        Text(error!!, color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
                        Spacer(Modifier.height(12.dp))
                    }

                    Button(
                        onClick = {
                            loading = true
                            error = null
                            scope.launch {
                                try {
                                    val resp: ApiResponse = RetrofitClient.api().login(
                                        mapOf("username" to username, "password" to password)
                                    )
                                    if (resp.success && resp.token != null) {
                                        val nickname = resp.user?.nickname ?: username
                                        TokenStore.saveLogin(
                                            context = context,
                                            token = resp.token,
                                            username = username,
                                            nickname = nickname
                                        )
                                        onLoginSuccess()
                                    } else {
                                        error = resp.message ?: "登录失败"
                                    }
                                } catch (e: Exception) {
                                    error = "网络错误：${e.message}"
                                } finally {
                                    loading = false
                                }
                            }
                        },
                        enabled = !loading && username.isNotBlank() && password.isNotBlank(),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier.fillMaxWidth().height(50.dp)
                    ) {
                        if (loading) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        } else {
                            Text("登 录", fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}
