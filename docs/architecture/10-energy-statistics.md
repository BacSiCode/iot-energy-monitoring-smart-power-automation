# Thống kê điện năng theo giờ và theo ngày

Hệ thống **ước tính** điện năng tiêu thụ của tải từ dòng điện đo được, gom theo giờ và theo ngày để người quản lý
thấy tải dùng bao nhiêu và việc tự tắt sau giờ đóng cửa tiết kiệm được bao nhiêu.

## Công thức

```
P (W)  = I (A) × NOMINAL_VOLTAGE (V) × POWER_FACTOR
E (Wh) = Σ P × Δt / 3600        (chỉ cộng khi relay ON)
```

- `I` là `current_a` trong telemetry (mô phỏng: biến trở, 4095 = 20 A).
- `NOMINAL_VOLTAGE` mặc định **220 V**, `POWER_FACTOR` mặc định **1**; đặt trong `.env`.
- `Δt` là khoảng giữa hai telemetry liên tiếp. Khoảng im lặng quá **10 s** (thiết bị mất kết nối) **không** được tích phân để không bịa số liệu.
- Mẫu dùng giá trị của **khoảng trước** (tích phân hình chữ nhật trái): dòng đo ở mẫu trước được giữ cho tới mẫu sau.
- Khi relay OFF hoặc thiết bị offline thì không tính điện năng.

## Điện năng tiết kiệm nhờ tự tắt

Khi luật 1 đã ngắt tải (`AUTO_SHUTDOWN`, cửa đóng, relay OFF), hệ thống cộng dồn

```
Tiết kiệm (Wh) = P_trước_khi_tắt × thời_gian_đang_tắt / 3600
```

với `P_trước_khi_tắt` là công suất lớn hơn 0 gần nhất khi relay còn ON. Phép tính dừng khi cửa mở và relay bật lại.
Đây là **ước tính** (giả định tải sẽ giữ nguyên nếu không bị tắt), không phải số đo.
Quy đổi tiền dùng `ENERGY_PRICE_PER_KWH` (mặc định 2500 đ/kWh), chỉ để hiển thị.

## Lưu trữ

Trong flow context của Node-RED (`s.energy`), lưu bền qua restart nhờ `contextStorage` dạng file:

| Trường | Ý nghĩa |
|---|---|
| `hours["YYYY-MM-DD HH"]` | xô theo giờ (giờ địa phương theo `TZ`), giữ 72 giờ |
| `days["YYYY-MM-DD"]` | xô theo ngày, giữ 31 ngày |
| mỗi xô | `wh`, `savedWh`, `onSec` (giây relay ON), `peakA` |
| `totalWh`, `savedTotalWh`, `since` | tổng cộng dồn và thời điểm bắt đầu |

Mã: hàm `accrueEnergy()` trong [state-engine.js](../../middleware/node-red/src/state-engine.js); định dạng báo cáo trong [api-energy.js](../../middleware/node-red/src/api-energy.js).

## API

`GET /api/energy` (qua nginx `/api/`):

```json
{
  "generatedAt": 1796530520825, "since": 1796530000000,
  "assumptions": { "voltage": 220, "powerFactor": 1, "pricePerKwh": 2500 },
  "nowW": 376.2, "totalWh": 41.3, "savedTotalWh": 12.5,
  "today":    { "key": "2026-12-06", "wh": 41.3, "kwh": 0.0413, "savedWh": 12.5, "onMinutes": 6.2, "peakA": 2.93 },
  "thisHour": { "key": "2026-12-06 11", "wh": 41.3, "onMinutes": 6.2, "peakA": 2.93 },
  "savedTodayCost": 0,
  "hourly": [ { "key": "2026-12-05 12", "label": "12h", "wh": 0, "kwh": 0, "savedWh": 0, "onMinutes": 0, "peakA": 0 } ],
  "daily":  [ { "key": "2026-12-06", "label": "06/12", "wh": 41.3, "kwh": 0.0413, "savedWh": 12.5, "onMinutes": 6.2, "peakA": 2.93 } ]
}
```

`hourly` luôn đủ 24 phần tử (24 giờ gần nhất, giờ chưa có dữ liệu = 0) và `daily` đủ 7 phần tử.

## Dashboard

Mục **Thống kê điện năng**: công suất hiện tại, điện năng giờ này, hôm nay, điện năng tiết kiệm; biểu đồ cột theo giờ (24 giờ) và theo ngày (7 ngày);
bảng số liệu và nút **tải CSV** (`energy-hourly.csv`, `energy-daily.csv`). Làm mới mỗi 5 s.

## Giới hạn

- Là ước tính mô phỏng: tải LED thật không chạy 220 V; số Wh chỉ có ý nghĩa tương đối. Với phần cứng thật cần đo điện áp hoặc dùng cảm biến công suất (ví dụ PZEM-004T) và hiệu chỉnh ACS712.
- Số liệu chỉ tích luỹ khi hệ thống chạy; nếu Node-RED dừng thì khoảng đó không được tính.
- Chưa lưu vào cơ sở dữ liệu thời gian; hướng mở rộng: InfluxDB/Grafana.

## Kiểm thử

[tests/energy.test.js](../../tests/energy.test.js) (ENERGY-01…09): cộng dồn Wh khi relay ON, điện áp/PF từ môi trường, không tính khi relay OFF,
bỏ qua khoảng im lặng, tách xô tại ranh giới giờ, ước tính tiết kiệm, cắt xô cũ, định dạng `GET /api/energy` (24 giờ, 7 ngày, điền 0) và trường hợp chưa có dữ liệu.
