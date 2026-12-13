# Thêm Đơn Nhanh

## Cách dùng

Mở **Thêm đơn → Thêm Đơn Nhanh**, dán danh sách rồi bấm **Quét danh sách**. Kiểm tra tên khách, hàng mua, thành tiền, trạng thái và ghi chú. Sửa các ô còn thiếu; chọn các đơn hợp lệ rồi bấm **Thêm … đơn**.

- Bỏ dấu gạch đầu dòng trước tên sản phẩm; giữ dấu gạch bên trong tên.
- Đưa nội dung trong ngoặc của tên khách, sản phẩm và trạng thái vào Ghi chú.
- Ô thành tiền và hoa hồng dùng **nghìn đồng**. Nhập `340` và `15` tương ứng với `340.000 ₫` và `15.000 ₫`.
- Tối đa 100 đơn / 20.000 ký tự mỗi lượt. Các đơn cùng tên khách vẫn riêng biệt; đơn có vẻ trùng được đánh dấu để đối chiếu.
- Bộ quét xử lý tại trình duyệt trước. Mẫu 5 đơn đã duyệt được đọc hoàn toàn tại trình duyệt, tổng `2.045.000 ₫`.
- Em Kem tự hỗ trợ tối đa 20 đoạn chưa đọc được trong một lượt quét. Không có nút AI riêng. Bản nháp do AI tách phải được đối chiếu trước khi chọn.
- Giá thiếu, không rõ đơn vị hoặc không xác định được số lượng cần được bổ sung thành tiền.

### Đối chiếu và chọn đơn

Tên khách có thể đứng riêng một dòng. Mỗi món có giá riêng nên đặt trên một dòng, có thể bắt đầu bằng dấu gạch ngang. Khi đổi khách, đặt tên mới trên một dòng riêng. Dùng dòng trống giữa các khách nếu tên dễ nhầm với sản phẩm.

- Hai dòng giá 380k và 550k cho tổng 930k. Tổng ghi sẵn khác phép tính sẽ để trống thành tiền.
- “Son + túi 380k” đã có giá cả bộ. Với “Son 340k + túi”, hãy nhập thành tiền hoặc bổ sung dòng “Tổng 380k” nếu đó là tổng đúng.
- Phí ship và giảm giá ghi rõ trên các dòng riêng được cộng và trừ một lần. Tiền cọc và thu COD được giữ riêng. Các đoạn không rõ vai trò tiền, AI chưa xử lý được hoặc vượt 20 đoạn vẫn hiện cùng nguồn để đối chiếu.
- **Chọn đơn hợp lệ** chỉ chọn các đơn đủ thông tin và phép cộng rõ ràng. **Chọn thêm … đơn có cảnh báo** cho phép chủ động chọn cả nhóm đủ trường. Đoạn chưa xử lý cần được kiểm tra và chọn thủ công. Đơn thiếu thành tiền vẫn bị khóa.
- Chỉ có **một lần xác nhận cho cả lô**. Kiểm tra số đã chọn, chưa chọn, cần xem lại, tổng tiền và tổng hoa hồng trước khi bấm OK. Hoa hồng mặc định là 0. Hộp xác nhận cho biết bao nhiêu đơn sẽ giữ mức 0. Lưu một phần vẫn giữ các bản nháp còn lại trên màn hình.

## Máy chủ

Triển khai theo thứ tự:

1. Áp dụng `supabase-quick-order-import.sql` trên dự án đang dùng. Tệp có thể chạy lại; không sửa đơn hiện có, không đổi RLS hay mở quyền ghi ID/phiên bản.
2. Triển khai `supabase/functions/order-chat/index.ts`. Đây là bản một tệp sinh từ `core.mjs`, có kiểm thử đồng bộ. Dùng lại Secrets `XKIRO_API_KEY` / `GROQ_API_KEY`, cấu hình origin và quota hiện có. Hàm tự xác minh access token với Supabase Auth rồi kiểm tra `order_members` trước khi gọi AI.
3. Xuất bản frontend qua nhánh `main` như các bản trước. GitHub Pages/Jekyll tự tạo phiên bản tài nguyên.

`POST order-chat` với `action: "parse_orders"` là nhánh độc lập với hội thoại. Nó chỉ nhận các đoạn nguồn cần trợ giúp, trả bản nháp đã kiểm tra và không đọc/ghi bảng đơn. Kết quả phải trích đúng nguồn; giá được đối chiếu với số tiền có đơn vị rõ ràng ngoài ngoặc. Các đoạn chưa xử lý đầy đủ vẫn được giữ tại frontend.

## Lưu cả lô và thử lại

`cloud.importOrders(rows)` gọi một RPC `public.import_orders(jsonb)`. Mỗi bản nháp mang `importId` UUID ổn định. RPC kiểm tra thành viên, xác thực toàn bộ lô, ghi đơn và biên nhận trong cùng một transaction. Lỗi một đơn làm hủy toàn bộ lượt ghi mới.

RPC công khai dùng `SECURITY INVOKER`; phần có quyền ghi biên nhận nằm trong schema `order_import_private`, xác minh `auth.uid()` và thành viên, dùng `search_path` cố định. Giữ schema này ngoài danh sách API exposed schemas. Client không đọc, sửa hay xóa được biên nhận. Trigger lịch sử và ID bigint của đơn tiếp tục hoạt động như cũ.

Khi mất phản hồi hoặc hết thời gian chờ, giao diện giữ nguyên mã và nội dung lô, cho phép **Kiểm tra và thử lưu lại**. Máy chủ trả biên nhận cũ cho cùng mã/nội dung thay vì tạo thêm đơn. Đơn đã được sửa hoặc xóa sau lần lưu đầu không bị ghi đè hay tạo lại bởi thao tác thử lại.

Lô đang chờ xác nhận được giữ trong `sessionStorage` riêng từng tài khoản để khôi phục sau tải lại trong tab. Đây không phải bản sao lưu vĩnh viễn: nếu đóng hẳn tab hoặc xóa dữ liệu trình duyệt, cần đối chiếu danh sách trước khi nhập lại cùng nội dung. Đổi tài khoản hủy kết quả quét còn chạy và dọn bản nháp trong bộ nhớ; tài khoản khác không nhìn thấy lô đang chờ.

## Kiểm thử

Các kiểm thử sử dụng Auth/PostgREST/AI giả lập và PostgreSQL qua PGlite; không thêm đơn thử vào hệ thống thật. Workflow `Frontend checks` chạy các nhóm mới cùng kiểm tra frontend hiện có.

Các nhóm chính: parser, điều phối AI, DOM nhập/lưu, adapter RPC, giao dịch/quyền SQL, backend AI, vòng đời đăng nhập/cập nhật trang, và cách ly demo. Test dependencies là `@electric-sql/pglite@0.3.14`, `linkedom@0.18.12`; không được nạp bởi ứng dụng.

Ví dụ chạy sau khi cài test dependencies vào một thư mục riêng:

```bash
NODE_PATH=/path/to/test-deps/node_modules node --test \
  tests/quick-order-parser.cjs tests/quick-order-flow.cjs \
  tests/quick-order-import.cjs tests/quick-order-cloud.cjs \
  tests/quick-order-import-sql.cjs tests/quick-order-ai.mjs \
  tests/quick-order-lifecycle.mjs tests/quick-order-demo.cjs
```

Bản demo vẫn được tạo bằng `node scripts/build-quick-order-demo.mjs`; nó dùng adapter riêng và CSP không cho kết nối mạng. Frontend production không tải adapter demo.
