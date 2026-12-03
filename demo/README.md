# Thêm Đơn Nhanh — bản demo

Bản test giữ giao diện và luồng Thêm đơn của ứng dụng hiện có. Bộ phân tích hoạt động trong trình duyệt, chưa gọi AI. Bản xuất demo dùng một adapter riêng thay Supabase và chỉ lưu đơn thử trên thiết bị.

## Mẫu nhập hiện tại

Nút **Dùng ví dụ** điền 5 dòng đúng theo mẫu người dùng cung cấp, phân tên khách và hàng mua bằng tab. Tự bỏ dấu `-` ở đầu sản phẩm, giữ dấu gạch bên trong tên hàng. Nội dung trong ngoặc ở tên khách hoặc sản phẩm được chuyển vào **Ghi chú**, ví dụ `Thread naautuu_nt` và `SHIP COD - ĐÃ ĐẶT HÀNG`.

Các thông tin COD/CK và giao hàng vẫn được nhận diện từ nội dung trạng thái. Không có trường số lượng; không tự nhân tiền hoặc thêm dòng số lượng vào ghi chú. Nếu có số ở đầu tên sản phẩm, số đó được giữ trong tên hàng. Giá ghi rõ theo từng sản phẩm như `/cây` cần nhập lại thành tiền cả đơn trước khi thêm.

Mẫu 5 dòng có tổng **2.045.000 đồng**. Ghi chú hiển thị trực tiếp trên thẻ đơn và có thể sửa trước khi thêm.

## Tạo bản xem thử

Từ thư mục gốc repository, chạy:

```sh
node scripts/build-quick-order-demo.mjs
```

Mở `dist/order.html` qua máy chủ tĩnh. Ví dụ khi chạy trên máy cá nhân:

```sh
python -m http.server 8080 --directory dist
```

Sau đó mở `http://localhost:8080/order.html`. Nút **Thêm Đơn Nhanh** nằm trong mục **Thêm đơn**, gồm cả biểu mẫu mở từ Tổng quan.

Build có thể nhận thư mục đích khác bằng đối số đầu tiên:

```sh
node scripts/build-quick-order-demo.mjs /absolute/path/to/demo-output
```

Đây là build tĩnh nên không cần cài package, API key hoặc migration. Quy trình build không commit, push hay sửa cấu hình Supabase nguồn. Chỉ dùng bản trong thư mục xuất để test luồng thêm: các trang gốc vẫn là ứng dụng thật.

## Dữ liệu và giới hạn

- Không cần tài khoản cửa hàng; đơn demo ban đầu trống.
- Đơn thử được lưu tại khóa riêng `kem-may.quick-order-demo.v1` trong LocalStorage của trình duyệt đang mở demo.
- Có thể xem, sửa, xóa đơn thử và xem thống kê bằng các trang có sẵn.
- Nút **Xóa đơn demo** chỉ xóa khóa đơn thử trên trình duyệt hiện tại.
- SDK, adapter Supabase thật, trợ lý AI, cập nhật tự động và chức năng tài khoản thật được loại khỏi bản xuất.
- Bản xuất có Content Security Policy với `connect-src 'none'`; mã cấu hình máy chủ thật không nằm trong `dist/app.js`.
- Nếu trình duyệt không cho lưu hoặc hết dung lượng, thao tác báo lỗi và không báo lưu thành công.
- Nhập cùng mã đơn nhiều lần chỉ lưu một bản. Cả lượt được kiểm tra trước khi ghi; một đơn không hợp lệ sẽ chặn toàn bộ lượt đó.
- Lịch sử thay đổi, đồng bộ nhiều thiết bị, phân quyền và AI chưa được mô phỏng trong bản test.

## Kiểm tra độc lập

```sh
node tests/quick-order-demo.cjs
node tests/quick-order-parser.cjs
```

Không triển khai adapter `demo/quick-order-cloud.js` vào website sản xuất. Trước khi tích hợp thật, cần thay bước lưu demo bằng luồng server có phân quyền, chống lưu lặp và kiểm tra dữ liệu phù hợp.
