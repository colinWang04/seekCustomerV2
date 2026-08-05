package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.ui.components.FeatureCard
import com.seekcustomer.app.ui.components.LoadingBox
import androidx.compose.ui.platform.LocalContext
import com.seekcustomer.app.data.TokenStore
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.ui.theme.GradientBluePurple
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
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(Brush.linearGradient(GradientBluePurple))
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        modifier = Modifier
                            .size(72.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.2f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Text("👤", fontSize = 36.sp)
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        if (nickname.isNotBlank()) nickname else username,
                        color = Color.White,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(Modifier.height(4.dp))
                    if (username.isNotBlank()) {
                        Text("账号：$username", color = Color.White.copy(alpha = 0.85f), fontSize = 13.sp)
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
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            ) { Text("退出登录") }
        }
    }
}
