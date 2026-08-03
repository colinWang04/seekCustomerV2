package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.GenTask
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AICreateScreen() {
    var queue by remember { mutableStateOf<List<GenTask>>(emptyList()) }
    var secretId by remember { mutableStateOf("") }
    var secretKey by remember { mutableStateOf("") }
    var imagePrompt by remember { mutableStateOf("") }
    var videoPrompt by remember { mutableStateOf("") }
    var postKeywords by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var resultMsg by remember { mutableStateOf<String?>(null) }
    var showCred by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun loadQueue() {
        try {
            val resp = RetrofitClient.api().getGenQueue()
            if (resp.success) queue = ApiUtil.parseList<GenTask>(resp)
        } catch (_: Exception) {}
    }

    LaunchedEffect(Unit) {
        loading = true
        loadQueue()
        loading = false
        // 轮询队列状态
        while (true) {
            delay(5000)
            loadQueue()
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // 腾讯云凭证
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("AI 创作中心", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text("使用腾讯云 AI（文生图/文生视频）生成内容，可发布到抖音/小红书", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { showCred = !showCred }) { Text(if (showCred) "收起凭证设置" else "配置腾讯云凭证") }
                if (showCred) {
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(value = secretId, onValueChange = { secretId = it }, label = { Text("SecretId") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = secretKey, onValueChange = { secretKey = it }, label = { Text("SecretKey") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    Button(
                        onClick = {
                            scope.launch {
                                resultMsg = null
                                try {
                                    val resp = RetrofitClient.api().saveCredentials(mapOf("secretId" to secretId, "secretKey" to secretKey))
                                    resultMsg = resp.message ?: "已保存"
                                } catch (e: Exception) { resultMsg = "保存失败：${e.message}" }
                            }
                        },
                        enabled = secretId.isNotBlank() && secretKey.isNotBlank(),
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("保存凭证") }
                }
            }
        }

        // 文生图
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("文生图", fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(value = imagePrompt, onValueChange = { imagePrompt = it }, label = { Text("图片描述") }, minLines = 2, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        scope.launch {
                            resultMsg = null
                            try {
                                val resp = RetrofitClient.api().genImage(mapOf("prompt" to imagePrompt.trim()))
                                resultMsg = resp.message ?: "已提交"
                                imagePrompt = ""
                                loadQueue()
                            } catch (e: Exception) { resultMsg = "提交失败：${e.message}" }
                        }
                    },
                    enabled = imagePrompt.isNotBlank(),
                    modifier = Modifier.fillMaxWidth()
                ) { Text("生成图片") }
            }
        }

        // 文生视频
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("文生视频（发布到抖音）", fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(value = videoPrompt, onValueChange = { videoPrompt = it }, label = { Text("视频主题描述") }, minLines = 2, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        scope.launch {
                            resultMsg = null
                            try {
                                val resp = RetrofitClient.api().genVideo(mapOf("theme" to videoPrompt.trim()))
                                resultMsg = resp.message ?: "已提交"
                                videoPrompt = ""
                                loadQueue()
                            } catch (e: Exception) { resultMsg = "提交失败：${e.message}" }
                        }
                    },
                    enabled = videoPrompt.isNotBlank(),
                    modifier = Modifier.fillMaxWidth()
                ) { Text("生成视频") }
            }
        }

        // AI 生成小红书笔记
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("AI 生成小红书笔记", fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text("生成后可到「小红书发布」发布", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(value = postKeywords, onValueChange = { postKeywords = it }, label = { Text("关键词") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        scope.launch {
                            resultMsg = null
                            try {
                                val resp = RetrofitClient.api().genPost(mapOf("keywords" to postKeywords.trim()))
                                resultMsg = resp.message ?: "笔记已生成"
                                postKeywords = ""
                            } catch (e: Exception) { resultMsg = "生成失败：${e.message}" }
                        }
                    },
                    enabled = postKeywords.isNotBlank(),
                    modifier = Modifier.fillMaxWidth()
                ) { Text("生成笔记") }
            }
        }

        // 生成队列
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("生成队列", fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                if (queue.isEmpty()) {
                    Text("暂无生成任务", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    queue.forEach { task ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                when (task.type) { "image" -> "🖼️"; "video" -> "🎬"; else -> "📄" },
                                fontSize = 16.sp
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(task.prompt ?: task.id, fontSize = 12.sp, modifier = Modifier.weight(1f), maxLines = 1)
                            StatusBadge(task.status)
                        }
                    }
                }
            }
        }

        resultMsg?.let {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), modifier = Modifier.fillMaxWidth()) {
                Text(it, modifier = Modifier.padding(12.dp), color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
            }
        }
    }
}
