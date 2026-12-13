// EEST addresses for emails and notifications (EEST-008), matching the app's routes (src/lib/router.ts):
// each opens the exact item. Relative paths; emails add APP_BASE_URL.
export const projectLink = (projectId: string) => `/projects/${projectId}`;
export const taskLink = (projectId: string, taskId: string) => `/projects/${projectId}/work/tasks?task=${taskId}`;
export const changeOrderLink = (projectId: string, changeOrderId: string) => `/projects/${projectId}/documents/change-orders?co=${changeOrderId}`;
export const orderLink = (orderId: string) => `/procurement/${orderId}`;
export const installDeviceLink = (projectId: string, deviceId?: string | null) => `/install?project=${projectId}${deviceId ? `&device=${deviceId}` : ""}`;
export const absoluteLink = (path: string) => (process.env.APP_BASE_URL ? `${process.env.APP_BASE_URL.replace(/\/+$/, "")}${path}` : null);
