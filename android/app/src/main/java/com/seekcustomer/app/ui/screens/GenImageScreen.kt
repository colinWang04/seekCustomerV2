package com.seekcustomer.app.ui.screens

import android.content.ContentValues
import android.graphics.Bitmap
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.imageLoader
import coil.request.ImageRequest
import coil.request.ImageResult
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.data.ImageDownloader
import com.seekcustomer.app.model.GenTask
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GenImageScreen() {
    var prompt by remember { mutableStateOf("") }
    var queue by remember { mutableStateOf<List<GenTask>>(emptyList()) }
    var resultMsg by remember { mutableStateOf<String?>(null) }
    var submitting by remember { mutableStateOf(false) }
    var previewUrl by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    suspend fun loadQueue() {
        try {
            val resp = RetrofitClient.api().getGenQueue()
            if (resp.success) {
                queue = ApiUtil.parseList<GenTask>(resp).filter { it.type == "image" }
            }
        } catch (_: Exception) {}
    }

    LaunchedEffect(Unit) {
        loadQueue()
        while (true) {
            delay(5000)
            loadQueue()
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        // 输入区
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("AI 文生图", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text("输入描述，AI 生成图片，可用于小红书笔记配图", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it },
                    label = { Text("图片描述") },
                    placeholder = { Text("例如：海边日落的动漫风格插画") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = {
                        scope.launch {
                            submitting = true
                            resultMsg = null
                            try {
                                val resp = RetrofitClient.api().genImage(mapOf("prompt" to prompt.trim()))
                                resultMsg = resp.message ?: "已加入生成队列"
                                prompt = ""
                                loadQueue()
                            } catch (e: Exception) { resultMsg = "提交失败：${e.message}" }
                            submitting = false
                        }
                    },
                    enabled = prompt.isNotBlank() && !submitting,
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (submitting) "提交中..." else "生成图片") }
            }
        }

        Spacer(Modifier.height(16.dp))

        Text("我的生成任务", fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))

        resultMsg?.let {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), modifier = Modifier.fillMaxWidth()) {
                Text(it, modifier = Modifier.padding(12.dp), color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
            }
            Spacer(Modifier.height(8.dp))
        }

        if (queue.isEmpty()) {
            EmptyBox("暂无图片生成任务", Modifier.weight(1f))
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(queue) { task ->
                    GenTaskCard(
                        task = task,
                        onPreview = { url -> previewUrl = url },
                        onDownload = { url ->
                            scope.launch {
                                resultMsg = if (ImageDownloader.download(context, url)) "图片已保存到相册" else "下载失败"
                            }
                        }
                    )
                }
            }
        }
    }

    // 预览大图弹窗
    previewUrl?.let { url ->
        Dialog(onDismissRequest = { previewUrl = null }) {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(modifier = Modifier.padding(16.dp)) {
                    AsyncImage(
                        model = url,
                        contentDescription = "预览图",
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxWidth().height(400.dp)
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End
                    ) {
                        TextButton(onClick = { previewUrl = null }) { Text("关闭") }
                        Spacer(Modifier.width(8.dp))
                        Button(onClick = {
                            scope.launch { resultMsg = if (ImageDownloader.download(context, url)) "图片已保存到相册" else "下载失败" }
                        }) { Text("下载") }
                    }
                }
            }
        }
    }
}

@Composable
private fun GenTaskCard(
    task: GenTask,
    onPreview: (String) -> Unit,
    onDownload: (String) -> Unit
) {
    val done = task.status == "done" && !task.resultUrl.isNullOrBlank()
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("🖼️", fontSize = 18.sp)
                Spacer(Modifier.width(10.dp))
                Text(
                    task.prompt ?: task.id,
                    fontSize = 13.sp,
                    modifier = Modifier.weight(1f),
                    maxLines = 2
                )
                Spacer(Modifier.width(8.dp))
                StatusBadge(task.status)
            }

            // 生成完成后显示图片 + 操作按钮
            if (done) {
                Spacer(Modifier.height(10.dp))
                AsyncImage(
                    model = task.resultUrl,
                    contentDescription = "生成的图片",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(180.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { onPreview(task.resultUrl!!) }
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = { onPreview(task.resultUrl!!) },
                        modifier = Modifier.weight(1f)
                    ) { Text("预览") }
                    Button(
                        onClick = { onDownload(task.resultUrl!!) },
                        modifier = Modifier.weight(1f)
                    ) { Text("下载") }
                }
            }
        }
    }
}
