# Thêm Đơn Nhanh: quét tự động và AI dự phòng

`quick-order-parser.js` đọc trước trên trình duyệt. Các đoạn thiếu tên, sản phẩm,
giá hoặc có đơn giá/nhiều số tiền/giá chưa rõ phạm vi mới được gửi vào action
`parse_orders` của Edge Function `order-chat`. Không có nút quét AI riêng.

## Cách xác minh tiền

AI trả **trích đoạn gốc**, không trả một tổng tiền tự tính. Schema phiên bản 2
tách từng sản phẩm, số lượng có bằng chứng, đơn giá, thành tiền từng sản phẩm,
tổng đã ghi, tiền cọc, phí ship, giảm giá và tiền còn lại. Server đối chiếu tên,
sản phẩm, các trích đoạn và mọi số tiền với nguồn, rồi tính bằng số nguyên VND.

- `2 cây Dior 029 giá 340k/cây, thêm túi 50k, cọc 200k` có tổng đơn
  **730.000đ**, cọc **200.000đ**, còn thu **530.000đ**.
- Số lưu trong trường giá là tổng đơn **trước khi trừ cọc**. Phép tính, tiền cọc
  và số còn thu nằm trong ghi chú. Không thêm trường số lượng trên giao diện.
- `2 cây Dior 029 giá 340k` chưa rõ giá mỗi cây hay cả hai: giữ giá trống để sửa.
- Tổng ghi sẵn mâu thuẫn với phép tính, tiền cọc lớn hơn tổng, tiền không rõ vai
  trò hoặc số lượng không có bằng chứng đều không trở thành một đơn sẵn sàng lưu.
- Nội dung trong ngoặc chuyển vào ghi chú, không tự cộng các số tiền trong ngoặc.
- Nguồn của từng đơn phải là một đoạn liên tục, đúng thứ tự, không chồng lấn.
  Đoạn bị bỏ sót được giữ lại thay vì âm thầm mất khỏi danh sách.

Các đơn AI đã xác minh vẫn được đánh dấu để người dùng đối chiếu. Khi nhấn thêm
đơn, chỉ xác nhận một lần cho cả lô. AI không tự lưu đơn; cơ chế lưu lô và retry
theo UUID giữ nguyên.

## Model và dự phòng

Thứ tự cho **action nhập đơn**:

1. Groq: `GROQ_IMPORT_MODEL`, hoặc `GROQ_MODEL`, hoặc `openai/gpt-oss-120b`.
2. xKiro: `XKIRO_IMPORT_MODEL`, hoặc `qwen/qwen3.8-max:free`.
3. Groq: `openai/gpt-oss-20b`, nếu khác model Groq đầu tiên.

Mỗi nhà cung cấp chỉ được gọi nếu có khóa tương ứng (`GROQ_API_KEY`,
`XKIRO_API_KEY`) trong Supabase Secrets. Các model GPT-OSS được yêu cầu trả JSON
Schema strict. Model xKiro dùng JSON object và được cùng bộ kiểm tra kiểm chứng.
Không gửi khóa ra trình duyệt hoặc log.

Hai ID Mistral cũ của luồng nhập đơn đã trả 404 và không còn trong danh mục
xKiro kiểm tra ngày 04/12/2026. Danh mục có thể tiếp tục thay đổi; các biến model
riêng cho nhập đơn giúp cập nhật mà không đổi model chat thông thường.

HTTP 200/JSON đúng cú pháp chưa được tính là thành công. Nếu còn thiếu trường
hoặc chưa xác minh được tiền, server thử model tiếp theo **chỉ với đoạn chưa
đạt**. Các đoạn đã đạt được giữ nguyên. Nếu mọi model đều thất bại, giữ kết quả
đã xác minh tốt nhất và phần chưa hiểu để người dùng sửa.

Mỗi lần quét tiêu thụ một lượt quota của ứng dụng, tối đa ba lượt gọi model,
11 giây mỗi lượt trong giới hạn 40 giây của request. Log chỉ ghi mã sự kiện,
nhà cung cấp, trạng thái lỗi và số lượng đoạn; không ghi nội dung đơn hoặc khóa.
`order_import_success` nghĩa là các đoạn đã qua kiểm tra cấu trúc và số tiền,
không phải bằng chứng rằng AI hiểu chính xác mọi câu tiếng Việt.

## Kiểm thử và triển khai

Kiểm thử backend dùng Auth và nhà cung cấp giả lập; kiểm thử giao diện dùng DOM
cục bộ, không tạo đơn trên Supabase thật. Bộ fixture ngữ nghĩa nằm trong
`tests/quick-order-ai-semantics.mjs`, chuyển model trong
`tests/quick-order-ai.mjs`, giao diện/ghép kết quả trong các bài flow/import.

`core.mjs` là mã được kiểm thử. Chạy `node scripts/build-order-chat.mjs` sau khi
sửa handler. `index.ts` là bản gộp tương ứng để triển khai
trên Supabase Dashboard; kiểm thử bắt buộc so sánh chính xác hai bản. Deploy
`order-chat` trước khi đưa frontend mới vào `main`. Hàm tự xác minh token qua
Supabase Auth, quyền `order_members` và quota như trước; thay đổi này không cần
SQL migration hoặc sửa quyền bảng.

Tài liệu nhà cung cấp:

- [Groq Structured Outputs](https://console.groq.com/docs/structured-outputs)
- [Danh mục model xKiro](https://api.xkiro.com/v1/models)
- [xKiro Chat Completions](https://docs.xkiro.com/api/chat-completions/)
