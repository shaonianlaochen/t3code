package expo.modules.t3agentnotifications

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val ALERT = 1
private const val SUMMARY = 2

class T3AgentNotificationsModule : Module() {
  private val channels = mapOf(
    "waiting_for_approval" to (R.string.tailnet_approval to NotificationManager.IMPORTANCE_HIGH),
    "waiting_for_input" to (R.string.tailnet_input to NotificationManager.IMPORTANCE_HIGH),
    "failed" to (R.string.tailnet_failed to NotificationManager.IMPORTANCE_DEFAULT),
    "completed" to (R.string.tailnet_completed to NotificationManager.IMPORTANCE_LOW)
  )

  private fun tag(environment: String) = "tailnet/" + Uri.encode(environment) + "/"

  private fun manager(context: Context): NotificationManager =
    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun createChannels(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    manager(context).createNotificationChannels(channels.map { (kind, spec) ->
      NotificationChannel("tailnet-$kind", context.getString(spec.first), spec.second).apply {
        lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
      }
    })
  }

  override fun definition() = ModuleDefinition {
    Name("T3AgentNotifications")

    Function("allowed") {
      appContext.reactContext?.let { manager(it).areNotificationsEnabled() } ?: false
    }
    Function("openChannels") {
      appContext.reactContext?.let { context ->
        createChannels(context)
        val settings = if (Build.VERSION.SDK_INT >= 26) {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        } else {
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))
        }
        context.startActivity(settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      Unit
    }
    Function("cancel") { environment: String?, thread: String? ->
      appContext.reactContext?.let { context ->
        val prefix = environment?.let(::tag) ?: "tailnet/"
        val notificationManager = manager(context)
        val active = notificationManager.activeNotifications.filter { it.tag?.startsWith(prefix) == true }
        val target = thread?.let { prefix + Uri.encode(it) }
        if (target != null) notificationManager.cancel(target, ALERT)
        val remaining = active.any { it.id == ALERT && it.tag != target }
        active.filter { target == null || (it.id == SUMMARY && !remaining) }
          .forEach { notificationManager.cancel(it.tag, it.id) }
      }
      Unit
    }
    Function("post") { environment: String, thread: String, kind: String, scheme: String, grouped: Boolean ->
      appContext.reactContext?.let { post(it, environment, thread, kind, scheme, grouped) } ?: false
    }
  }

  @SuppressLint("MissingPermission")
  private fun post(context: Context, environment: String, thread: String, kind: String, scheme: String, grouped: Boolean): Boolean {
    if (environment.isBlank() || thread.isBlank() || !scheme.matches(Regex("[a-z][a-z0-9+.-]*"))) return false
    val spec = channels[kind] ?: return false
    val manager = manager(context)
    if (!manager.areNotificationsEnabled()) return false
    createChannels(context)
    val channel = "tailnet-$kind"
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return false
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
    val path = Uri.Builder().scheme(scheme).authority("local-alert").appendPath(environment).appendPath(thread).build()
    launch.setAction(Intent.ACTION_VIEW).setData(path)
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val open = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val group = tag(environment)
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.agent_activity_mark)
      .setContentTitle(context.getString(spec.first))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(open)
    if (grouped) builder.setGroup(group).setSilent(true)
    return try {
      manager.notify(group + Uri.encode(thread), ALERT, builder.build())
      if (grouped) {
        manager.notify(group, SUMMARY, builder.setGroupSummary(true)
          .setContentTitle(context.getString(R.string.tailnet_summary)).build())
      }
      true
    } catch (_: SecurityException) {
      // Android can revoke permission between the check and delivery.
      false
    }
  }
}
