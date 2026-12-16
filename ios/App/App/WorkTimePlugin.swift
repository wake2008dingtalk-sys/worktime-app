import Foundation
import UIKit
import CoreLocation
import UserNotifications
import Capacitor

@objc(WorkTimePlugin)
public class WorkTimePlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    public let identifier = "WorkTimePlugin"
    public let jsName = "WorkTimePlugin"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "syncSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startService", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopService", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isServiceRunning", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sqliteSave", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sqliteLoad", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveDataBackup", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadDataBackup", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isBackgroundLocationGranted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fontInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAppSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureExactAlarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestBatteryExemption", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "backgroundDiagnose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBatterySettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAutoStartSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkFloatPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showFloatWindow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideFloatWindow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startVpnService", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopVpnService", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isVpnRunning", returnType: CAPPluginReturnPromise)
    ]

    private let defaults = UserDefaults.standard
    private var locManager: CLLocationManager?
    private var settings: [String: Any] = [:]
    private let kService = "wt_ios_service_running"
    private let kSettings = "wt_ios_native_settings"

    override public func load() {
        if let saved = defaults.dictionary(forKey: kSettings) { settings = saved }
    }

    // MARK: - 文件路径
    private func docsURL(_ name: String) -> URL {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        return dir.appendingPathComponent(name)
    }

    // MARK: - 设置同步
    @objc func syncSettings(_ call: CAPPluginCall) {
        settings = call.getObject("data") ?? [:]
        if settings.isEmpty {
            // 兼容直接平铺传参
            for k in ["workLat", "workLng", "fenceRadius", "startMinOfDay", "endMinOfDay",
                      "autoCheckIn", "offDay", "pollInterval"] {
                if let v = call.getAny(k) { settings[k] = v }
            }
        }
        defaults.set(settings, forKey: kSettings)
        if defaults.bool(forKey: kService) { configureMonitoring() }
        call.resolve(["ok": true])
    }

    // MARK: - 后台定位服务（iOS：显著位置变化 + 围栏区域监控）
    @objc func startService(_ call: CAPPluginCall) {
        defaults.set(true, forKey: kService)
        DispatchQueue.main.async {
            self.ensureLocationManager()
            self.configureMonitoring()
        }
        call.resolve(["running": true])
    }

    @objc func stopService(_ call: CAPPluginCall) {
        defaults.set(false, forKey: kService)
        if let m = locManager {
            m.stopUpdatingLocation()
            m.stopMonitoringSignificantLocationChanges()
            for r in m.monitoredRegions { m.stopMonitoring(for: r) }
        }
        call.resolve(["running": false])
    }

    @objc func isServiceRunning(_ call: CAPPluginCall) {
        call.resolve(["running": defaults.bool(forKey: kService)])
    }

    /// iOS 13 兼容：authorizationStatus 静态方法/实例属性都是 iOS 14+，低版本走旧 API
    private func authStatus() -> CLAuthorizationStatus {
        if #available(iOS 14.0, *) {
            return locManager?.authorizationStatus ?? .notDetermined
        }
        return CLLocationManager.authorizationStatus()
    }

    private func ensureLocationManager() {
        if locManager == nil {
            let m = CLLocationManager()
            m.delegate = self
            m.desiredAccuracy = kCLLocationAccuracyBest
            m.allowsBackgroundLocationUpdates = true
            m.pausesLocationUpdatesAutomatically = false
            locManager = m
        }
        let st = authStatus()
        if st == .notDetermined {
            locManager!.requestWhenInUseAuthorization()
        } else if st == .authorizedWhenInUse {
            locManager!.requestAlwaysAuthorization()
        }
    }

    private func configureMonitoring() {
        guard let m = locManager else { return }
        guard defaults.bool(forKey: kService) else { return }
        m.stopMonitoringSignificantLocationChanges()
        for r in m.monitoredRegions { m.stopMonitoring(for: r) }
        m.startMonitoringSignificantLocationChanges()
        if let lat = num("workLat"), let lng = num("workLng") {
            let radius = max(50.0, min(1000.0, num("fenceRadius") ?? 200.0))
            let center = CLLocationCoordinate2D(latitude: lat, longitude: lng)
            let region = CLCircularRegion(center: center, radius: radius, identifier: "wt-work")
            region.notifyOnEntry = true
            region.notifyOnExit = false
            m.startMonitoring(for: region)
        }
        m.startUpdatingLocation()
    }

    private func num(_ key: String) -> Double? {
        if let v = settings[key] as? NSNumber { return v.doubleValue }
        if let v = settings[key] as? Double { return v }
        if let v = settings[key] as? Int { return Double(v) }
        if let s = settings[key] as? String { return Double(s) }
        return nil
    }

    // MARK: - CLLocationManagerDelegate
    public func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        autoSignIfDue()
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let loc = locations.last else { return }
        guard let lat = num("workLat"), let lng = num("workLng") else { return }
        let work = CLLocation(latitude: lat, longitude: lng)
        let radius = num("fenceRadius") ?? 200.0
        if loc.distance(from: work) <= radius { autoSignIfDue() }
    }

    public func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
        if status == .authorizedAlways || status == .authorizedWhenInUse {
            if defaults.bool(forKey: kService) { configureMonitoring() }
        }
    }

    /// 到点且人在围栏内 → 写一条签到记录（与 JS 的 records 结构保持一致）
    private func autoSignIfDue() {
        let auto = (settings["autoCheckIn"] as? Bool) ?? (settings["autoCheckIn"] as? NSNumber)?.boolValue ?? true
        if !auto { return }
        if ((settings["offDay"] as? Bool) ?? false) { return }
        let now = Date()
        let cal = Calendar.current
        let mins = cal.component(.hour, from: now) * 60 + cal.component(.minute, from: now)
        let startMin = Int(num("startMinOfDay") ?? 540)
        let endMin = Int(num("endMinOfDay") ?? 1080)
        if mins < startMin || mins > endMin { return }

        let df = DateFormatter()
        df.dateFormat = "yyyy-MM-dd"
        df.locale = Locale(identifier: "en_US_POSIX")
        let dk = df.string(from: now)

        var store = (readStore() ?? [:])
        var records = (store["records"] as? [[String: Any]]) ?? []
        let hasIn = records.contains { (($0["dateKey"] as? String) == dk) && (($0["type"] as? String) == "in") && !(($0["deleted"] as? Bool) ?? false) }
        if hasIn { return }

        let rec: [String: Any] = [
            "id": UUID().uuidString,
            "dateKey": dk,
            "type": "in",
            "time": Int(now.timeIntervalSince1970 * 1000),
            "source": "native",
            "lat": (locManager?.location?.coordinate.latitude) ?? num("workLat") ?? 0,
            "lng": (locManager?.location?.coordinate.longitude) ?? num("workLng") ?? 0
        ]
        records.append(rec)
        store["records"] = records
        writeStore(store)
        notifyListeners("signEvent", data: ["type": "in", "time": rec["time"] ?? 0])
        pushLocalNotice(title: "WorkTime", body: "已自动签到上班")
    }

    private func pushLocalNotice(title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }

    // MARK: - 本地 JSON 存储（替代 Android SQLite）
    private func storeURL() -> URL { docsURL("worktime-store.json") }
    private func readStore() -> [String: Any]? {
        guard let data = try? Data(contentsOf: storeURL()) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
    private func writeStore(_ obj: [String: Any]) {
        if let data = try? JSONSerialization.data(withJSONObject: obj) {
            try? data.write(to: storeURL(), options: .atomic)
        }
    }

    @objc func sqliteSave(_ call: CAPPluginCall) {
        let settingsStr = call.getString("settings") ?? "{}"
        let recordsStr = call.getString("records") ?? "{}"
        let sObj = (try? JSONSerialization.jsonObject(with: Data(settingsStr.utf8))) ?? [String: Any]()
        let rObj = (try? JSONSerialization.jsonObject(with: Data(recordsStr.utf8))) as? [String: Any] ?? [:]
        let recs = (rObj["records"] as? [[String: Any]]) ?? []
        var store = readStore() ?? [:]
        store["settings"] = sObj
        store["records"] = recs
        writeStore(store)
        call.resolve(["success": true])
    }

    @objc func sqliteLoad(_ call: CAPPluginCall) {
        guard let store = readStore() else {
            call.resolve(["success": true, "data": "{\"settings\":{},\"records\":[]}"])
            return
        }
        let out: [String: Any] = [
            "settings": store["settings"] ?? [String: Any](),
            "records": store["records"] ?? [[String: Any]]()
        ]
        if let data = try? JSONSerialization.data(withJSONObject: out),
           let str = String(data: data, encoding: .utf8) {
            call.resolve(["success": true, "data": str])
        } else {
            call.resolve(["success": false])
        }
    }

    // MARK: - 文件备份
    @objc func saveDataBackup(_ call: CAPPluginCall) {
        let data = call.getString("data") ?? ""
        do {
            try data.write(to: docsURL("worktime-backup.json"), atomically: true, encoding: .utf8)
            call.resolve(["success": true])
        } catch { call.resolve(["success": false, "error": error.localizedDescription]) }
    }

    @objc func loadDataBackup(_ call: CAPPluginCall) {
        let url = docsURL("worktime-backup.json")
        if let str = try? String(contentsOf: url, encoding: .utf8) {
            call.resolve(["success": true, "data": str])
        } else {
            call.resolve(["success": false])
        }
    }

    // MARK: - 权限与诊断
    @objc func isBackgroundLocationGranted(_ call: CAPPluginCall) {
        let st = authStatus()
        call.resolve(["granted": st == .authorizedAlways])
    }

    @objc func openAppSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        call.resolve()
    }

    @objc func ensureExactAlarm(_ call: CAPPluginCall) { call.resolve(["granted": true]) }
    @objc func requestBatteryExemption(_ call: CAPPluginCall) { call.resolve(["ignoring": true]) }
    @objc func backgroundDiagnose(_ call: CAPPluginCall) {
        let st = authStatus()
        call.resolve([
            "exactAlarm": true,
            "batteryUnrestricted": true,
            "backgroundLocation": st == .authorizedAlways,
            "serviceRunning": defaults.bool(forKey: kService)
        ])
    }
    @objc func openBatterySettings(_ call: CAPPluginCall) { openAppSettings(call) }
    @objc func openAutoStartSettings(_ call: CAPPluginCall) { openAppSettings(call) }

    // iOS 无悬浮窗 / VPN 保活概念，返回空实现，JS 侧有存在性判断
    @objc func checkFloatPermission(_ call: CAPPluginCall) { call.resolve(["granted": false]) }
    @objc func showFloatWindow(_ call: CAPPluginCall) { call.resolve(["ok": false]) }
    @objc func hideFloatWindow(_ call: CAPPluginCall) { call.resolve(["ok": true]) }
    @objc func startVpnService(_ call: CAPPluginCall) { call.resolve(["ok": false]) }
    @objc func stopVpnService(_ call: CAPPluginCall) { call.resolve(["ok": true]) }
    @objc func isVpnRunning(_ call: CAPPluginCall) { call.resolve(["running": false]) }

    @objc func fontInfo(_ call: CAPPluginCall) {
        let size = UIFont.systemFontSize
        call.resolve([
            "native": ["systemFontSize": size],
            "css": "",
            "ua": ""
        ])
    }
}
