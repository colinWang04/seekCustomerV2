package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.TokenStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var baseUrl by remember { mutableStateOf(RetrofitClient.DEFAULT_BASE_URL) }
    var saved by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        baseUrl = TokenStore.baseUrlFlow(context).first().ifBlank { RetrofitClient.DEFAULT_BASE_URL }
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("服务器配置", style = MaterialTheme.typography.titleMedium)
        Text(
            "App 需要连接运行 SeekCustomer 服务的主机。\n- Android 模拟器访问本机：http://192.168.0.104:3000/api/\n- 真机访问局域网主机：http://<电脑IP>:3000/api/\n请确保电脑防火墙允许 3000 端口访问。",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        OutlinedTextField(
            value = baseUrl,
            onValueChange = { baseUrl = it },
            label = { Text("服务器地址") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        saved?.let {
            Text(it, color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
        }
        Button(
            onClick = {
                scope.launch {
                    try {
                        TokenStore.saveBaseUrl(context, baseUrl.trim())
                        saved = "已保存，重启 App 生效"
                    } catch (e: Exception) {
                        saved = "保存失败：${e.message}"
                    }
                }
            },
            modifier = Modifier.fillMaxWidth()
        ) { Text("保存") }
    }
}
