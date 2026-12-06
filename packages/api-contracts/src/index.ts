// API Contracts - Shared types and schemas between frontend and backend

export interface HealthResponse {
  status: 'healthy' | 'unhealthy';
  timestamp: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  hasNext: boolean;
  hasPrev: boolean;
}