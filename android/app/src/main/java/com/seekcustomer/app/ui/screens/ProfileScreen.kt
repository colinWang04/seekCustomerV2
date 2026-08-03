package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.ui.components.FeatureCard
import com.seekcustomer.app.ui.components.LoadingBox
import androidx.compose.ui.platform.LocalContext
import com.seekcustomer.app.data.TokenStore
import com.seekcustomer.app.api.RetrofitClient
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

@Composable
fun ProfileScreen(
    onOpenPublish: () -> Unit,
    onOpenAICreate: () -> Unit,
    onOpenSettings: () -> Unit,
    onLogout: () -> Unit
) {
    val context = LocalContext.current
    var nickname by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        nickname = TokenStore.nicknameFlow(context).first()
        // 尝试获取最新用户信息
        try {
            val resp = RetrofitClient.api().getUserInfo()
            if (resp.success) {
                resp.user?.let {
                    username = it.username
                    if (!it.nickname.isNullOrBlank()) {
                        nickname = it.nickname
                        TokenStore.updateNickname(context, it.nickname)
                    }
                }
            }
        } catch (_: Exception) {}
        loading = false
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary), modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(20.dp)) {
                    Text("👤", fontSize = 40.sp)
                    Spacer(Modifier.height(8.dp))
                    Text(if (nickname.isNotBlank()) nickname else username, color = MaterialTheme.colorScheme.onPrimary, fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
                    Spacer(Modifier.height(4.dp))
                    if (username.isNotBlank()) {
                        Text("账号：$username", color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.8f), fontSize = 13.sp)
                    }
                }
            }
        }
        item { FeatureCard("AI 创作", "AI 生成图文/视频内容", "✨", onClick = onOpenAICreate) }
        item { FeatureCard("发布中心", "查看已发布内容", "📤", onClick = onOpenPublish) }
        item { FeatureCard("设置", "服务器地址等配置", "⚙️", onClick = onOpenSettings) }
        item {
            Button(
                onClick = { onLogout() },
                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                modifier = Modifier.fillMaxWidth()
            ) { Text("退出登录") }
        }
    }
}
