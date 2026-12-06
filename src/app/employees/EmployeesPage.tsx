"use client";

import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  LeftOutlined,
  PhoneOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  StopOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  ConfigProvider,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./employees.module.css";

const { Text, Title } = Typography;

type EmployeeStatus = "active" | "inactive";
type EmployeeFilter = "all" | EmployeeStatus;
const directoryPageSize = 20;

type Employee = {
  id: string;
  name: string;
  phone: string;
  status: EmployeeStatus;
  hiredDate: string;
  terminatedDate: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  compensation: {
    employeeId: string;
    baseSalary: number;
    commission: number;
    createdAt: string;
    updatedAt: string;
    updatedBy: string;
    effectiveFrom: string;
    compensationType: "daily" | "monthly";
    commissionType: "none" | "sales_bucket";
    commissionBucketSales: number;
    commissionBucketAmount: number;
    commissionRoundupThreshold: number;
  } | null;
};

type EmployeeFormValues = {
  name: string;
  phone?: string;
  status: EmployeeStatus;
  hiredDate: Dayjs;
  terminatedDate?: Dayjs;
  baseSalary: number;
  commissionType: "none" | "sales_bucket";
  commissionBucketSales: number;
  commissionBucketAmount: number;
  commissionRoundupThreshold: number;
  compensationEffectiveFrom: Dayjs;
  compensationType: "daily" | "monthly";
};

type EmployeesResponse = {
  ok: boolean;
  employees?: Employee[];
  employee?: Employee;
  error?: string;
};

export function EmployeesPage() {
  const [form] = Form.useForm<EmployeeFormValues>();
  const formStatus = Form.useWatch("status", form);
  const formCommissionType = Form.useWatch("commissionType", form);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string>();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<EmployeeFilter>(
    "all",
  );
  const [mobilePage, setMobilePage] = useState(1);
  const mobileResults = useRef<HTMLParagraphElement>(null);
  const [editingEmployee, setEditingEmployee] = useState<Employee>();
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const loadEmployees = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    try {
      const response = await requestEmployees("/api/employees", { signal });
      setEmployees(response.employees || []);
    } catch (requestError) {
      if (!signal?.aborted) setError(getErrorMessage(requestError));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      void loadEmployees(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [loadEmployees]);

  const filteredEmployees = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return employees.filter((employee) => {
      const matchesStatus =
        statusFilter === "all" || employee.status === statusFilter;
      const matchesQuery =
        !normalizedQuery ||
        employee.name.toLocaleLowerCase().includes(normalizedQuery) ||
        employee.phone.toLocaleLowerCase().includes(normalizedQuery) ||
        employee.id.toLocaleLowerCase().includes(normalizedQuery);
      return matchesStatus && matchesQuery;
    });
  }, [employees, query, statusFilter]);

  const mobilePageCount = Math.max(1, Math.ceil(filteredEmployees.length / directoryPageSize));
  const currentMobilePage = Math.min(mobilePage, mobilePageCount);
  const startIndex = (currentMobilePage - 1) * directoryPageSize;
  const updateQuery = (value: string) => {
    setQuery(value);
    setMobilePage(1);
  };
  const updateStatusFilter = (value: EmployeeFilter) => {
    setStatusFilter(value);
    setMobilePage(1);
  };
  const goToMobilePage = (value: number) => {
    setMobilePage(value);
    mobileResults.current?.focus();
  };

  const openCreateModal = () => {
    setEditingEmployee(undefined);
    form.setFieldsValue({
      name: "",
      phone: "",
      status: "active",
      hiredDate: dayjs(getBangkokDate()),
      terminatedDate: undefined,
      baseSalary: 0,
      commissionType: "none",
      commissionBucketSales: 10_000,
      commissionBucketAmount: 70,
      commissionRoundupThreshold: 8_000,
      compensationEffectiveFrom: dayjs(getBangkokDate()),
      compensationType: "monthly",
    });
    setModalOpen(true);
  };

  const openEditModal = (employee: Employee) => {
    setEditingEmployee(employee);
    form.setFieldsValue({
      name: employee.name,
      phone: employee.phone,
      status: employee.status,
      hiredDate: dayjs(employee.hiredDate),
      terminatedDate: employee.terminatedDate
        ? dayjs(employee.terminatedDate)
        : undefined,
      baseSalary: employee.compensation?.baseSalary || 0,
      commissionType: employee.compensation?.commissionType || "none",
      commissionBucketSales:
        employee.compensation?.commissionBucketSales || 10_000,
      commissionBucketAmount:
        employee.compensation?.commissionBucketAmount || 70,
      commissionRoundupThreshold:
        employee.compensation?.commissionRoundupThreshold || 8_000,
      compensationEffectiveFrom: dayjs(getBangkokDate()),
      compensationType: employee.compensation?.compensationType || "monthly",
    });
    setModalOpen(true);
  };

  const saveEmployee = async (values: EmployeeFormValues) => {
    setSubmitting(true);
    setError(undefined);
    setNotice(undefined);
    const payload = {
      name: values.name,
      phone: values.phone || "",
      status: values.status,
      hiredDate: values.hiredDate.format("YYYY-MM-DD"),
      terminatedDate:
        values.status === "inactive" && values.terminatedDate
          ? values.terminatedDate.format("YYYY-MM-DD")
          : "",
      baseSalary: values.baseSalary || 0,
      commission: 0,
      commissionType: values.commissionType,
      commissionBucketSales:
        values.commissionType === "sales_bucket"
          ? values.commissionBucketSales
          : 0,
      commissionBucketAmount:
        values.commissionType === "sales_bucket"
          ? values.commissionBucketAmount
          : 0,
      commissionRoundupThreshold:
        values.commissionType === "sales_bucket"
          ? values.commissionRoundupThreshold
          : 0,
      compensationEffectiveFrom:
        values.compensationEffectiveFrom.format("YYYY-MM-DD"),
      compensationType: values.compensationType,
    };

    try {
      await requestEmployees(
        editingEmployee
          ? `/api/employees/${encodeURIComponent(editingEmployee.id)}`
          : "/api/employees",
        {
          method: editingEmployee ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      setNotice(editingEmployee ? "Employee updated." : "Employee added.");
      setModalOpen(false);
      form.resetFields();
      await loadEmployees();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  };

  const changeStatus = async (employee: Employee) => {
    const nextStatus: EmployeeStatus =
      employee.status === "active" ? "inactive" : "active";
    setUpdatingId(employee.id);
    setError(undefined);
    setNotice(undefined);
    try {
      await requestEmployees(
        `/api/employees/${encodeURIComponent(employee.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: nextStatus,
            terminatedDate:
              nextStatus === "inactive" ? getBangkokDate() : "",
          }),
        },
      );
      setNotice(
        nextStatus === "active"
          ? `${employee.name} activated.`
          : `${employee.name} deactivated.`,
      );
      await loadEmployees();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setUpdatingId(undefined);
    }
  };

  const columns: ColumnsType<Employee> = [
    {
      title: "Employee",
      key: "employee",
      fixed: "left",
      width: 230,
      render: (_, employee) => (
        <div className={styles.employeeCell}>
          <Text strong>{employee.name}</Text>
          <Text copyable={{ text: employee.id }} type="secondary">
            {employee.id}
          </Text>
        </div>
      ),
    },
    {
      title: "Phone",
      dataIndex: "phone",
      width: 150,
      render: (phone: string) =>
        phone ? (
          <a href={`tel:${phone}`}>
            <PhoneOutlined /> {phone}
          </a>
        ) : (
          <Text type="secondary">Not set</Text>
        ),
    },
    {
      title: "Status",
      dataIndex: "status",
      width: 110,
      render: (status: EmployeeStatus) => (
        <Tag color={status === "active" ? "success" : "default"}>
          {status === "active" ? "Active" : "Inactive"}
        </Tag>
      ),
    },
    {
      title: "Pay type",
      key: "compensationType",
      width: 110,
      render: (_, employee) =>
        employee.compensation ? (
          <Tag
            color={
              employee.compensation.compensationType === "daily"
                ? "blue"
                : "purple"
            }
          >
            {employee.compensation.compensationType === "daily"
              ? "Daily"
              : "Monthly"}
          </Tag>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
    {
      title: "Base salary",
      key: "baseSalary",
      width: 140,
      align: "right",
      render: (_, employee) => (
        <div className={styles.employeeCell}>
          <Text>{formatMoney(employee.compensation?.baseSalary)}</Text>
          {employee.compensation ? (
            <Text type="secondary">
              From {formatDate(employee.compensation.effectiveFrom)}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      title: "Commission",
      key: "commission",
      width: 220,
      align: "right",
      render: (_, employee) =>
        employee.compensation?.commissionType === "sales_bucket" ? (
          <div className={styles.employeeCell}>
            <Tag color="cyan">Sales buckets</Tag>
            <Text>
              {formatMoney(employee.compensation.commissionBucketAmount)} per{" "}
              {formatMoney(employee.compensation.commissionBucketSales)}
            </Text>
            <Text type="secondary">
              Round at{" "}
              {formatMoney(employee.compensation.commissionRoundupThreshold)}
            </Text>
          </div>
        ) : (
          <Text type="secondary">None</Text>
        ),
    },
    {
      title: "Hired",
      dataIndex: "hiredDate",
      width: 130,
      render: formatDate,
    },
    {
      title: "Terminated",
      dataIndex: "terminatedDate",
      width: 130,
      render: formatDate,
    },
    {
      title: "Updated",
      dataIndex: "updatedAt",
      width: 170,
      render: formatDateTime,
    },
    {
      title: "Actions",
      key: "actions",
      fixed: "right",
      width: 112,
      render: (_, employee) => (
        <Space size={4}>
          <Tooltip title="Edit employee">
            <Button
              aria-label={`Edit ${employee.name}`}
              icon={<EditOutlined />}
              onClick={() => openEditModal(employee)}
            />
          </Tooltip>
          <EmployeeStatusAction employee={employee} busy={updatingId === employee.id} onConfirm={changeStatus} />
        </Space>
      ),
    },
  ];

  const activeCount = employees.filter(
    (employee) => employee.status === "active",
  ).length;

  return (
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#157347",
          colorBgLayout: "#f3f5f4",
          colorBorderSecondary: "#e1e5e2",
          borderRadius: 6,
          fontFamily: "Arial, Helvetica, sans-serif",
        },
      }}
    >
      <div className={styles.appShell}>
        <main className={styles.content}>
          <header className={styles.pageHeader}>
            <div className={styles.pageHeading}>
              <span className={styles.eyebrow}>People</span>
              <Title level={1}>Employees</Title>
              <Text className={styles.pageSubtitle} type="secondary">
                Manage employees.
              </Text>
            </div>
            <a href="/employees/advances" className={styles.advancesLink}>Salary advances</a>
            <nav className={styles.mobileActions} aria-label="Employee page actions">
              <Button
                icon={<UserAddOutlined aria-hidden="true" />}
                type="primary"
                onClick={openCreateModal}
                className={styles.mobileAdd}
              >
                Add employee
              </Button>
              <Button
                aria-label="Refresh employees"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void loadEmployees()}
                className={styles.mobileRefresh}
              />
            </nav>
            <Space className={styles.pageActions} wrap>
              <Button href="/employees/advances">Salary advances</Button>
              <Button href="/" icon={<ArrowLeftOutlined />}>
                Home
              </Button>
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void loadEmployees()}
              >
                Refresh
              </Button>
              <Button
                icon={<UserAddOutlined />}
                type="primary"
                onClick={openCreateModal}
              >
                Add employee
              </Button>
            </Space>
          </header>

          {error ? (
            <Alert
              closable
              className={styles.alert}
              title={error}
              showIcon
              type="error"
              onClose={() => setError(undefined)}
            />
          ) : null}
          {notice ? (
            <Alert
              closable
              className={styles.alert}
              title={notice}
              showIcon
              type="success"
              onClose={() => setNotice(undefined)}
            />
          ) : null}

          <section className={styles.mobileDirectory} aria-label="Employee directory" aria-busy={loading}>
            <div className={styles.mobileControls}>
              <Input
                allowClear
                aria-label="Search employees"
                prefix={<SearchOutlined />}
                placeholder="Search name, phone, or ID"
                value={query}
                onChange={(event) => updateQuery(event.target.value)}
              />
              <div className={styles.statusFilters} role="group" aria-label="Filter employee status">
                {([
                  ["all", "All", employees.length],
                  ["active", "Active", activeCount],
                  ["inactive", "Inactive", employees.length - activeCount],
                ] as const).map(([value, label, count]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={statusFilter === value}
                    onClick={() => updateStatusFilter(value)}
                  >
                    {label} <span>{count}</span>
                  </button>
                ))}
              </div>
            </div>

            {loading && !employees.length ? (
              <div className={styles.directoryMessage} role="status"><Spin size="small" /> Loading employees…</div>
            ) : !filteredEmployees.length ? (
              <p className={styles.directoryMessage} role="status">
                {error ? "Employee directory unavailable." : "No employees found."}
              </p>
            ) : (
              <>
                <p className={styles.resultCount} role="status" tabIndex={-1} ref={mobileResults}>
                  Showing {startIndex + 1}–{Math.min(startIndex + directoryPageSize, filteredEmployees.length)} of {filteredEmployees.length}
                </p>
                <ul className={styles.employeeList} aria-label="Employees">
                  {filteredEmployees.slice(startIndex, startIndex + directoryPageSize).map((employee) => (
                    <li key={employee.id}>
                      <EmployeeCard
                        employee={employee}
                        busy={updatingId === employee.id}
                        onEdit={openEditModal}
                        onStatusChange={changeStatus}
                      />
                    </li>
                  ))}
                </ul>
                {mobilePageCount > 1 ? (
                  <nav className={styles.mobilePagination} aria-label="Employee pages">
                    <Button icon={<LeftOutlined />} disabled={currentMobilePage === 1} onClick={() => goToMobilePage(currentMobilePage - 1)}>Previous</Button>
                    <span>Page {currentMobilePage} of {mobilePageCount}</span>
                    <Button icon={<RightOutlined />} iconPlacement="end" disabled={currentMobilePage === mobilePageCount} onClick={() => goToMobilePage(currentMobilePage + 1)}>Next</Button>
                  </nav>
                ) : null}
              </>
            )}
          </section>

          <div className={styles.desktopDirectory}>
            <Row className={styles.summaryGrid} gutter={[12, 12]}>
              <Col xs={24} sm={8}>
                <Card>
                  <Statistic title="Employees" value={employees.length} />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card>
                  <Statistic title="Active" value={activeCount} />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card>
                  <Statistic
                    title="Inactive"
                    value={employees.length - activeCount}
                  />
                </Card>
              </Col>
            </Row>

            <Card className={styles.employeeTableCard}>
              <div className={styles.filters}>
                <Input
                  allowClear
                  aria-label="Search employees"
                  prefix={<SearchOutlined />}
                  placeholder="Search name, phone, or ID"
                  value={query}
                  onChange={(event) => updateQuery(event.target.value)}
                />
                <Select
                  aria-label="Filter employee status"
                  options={[
                    { label: "All statuses", value: "all" },
                    { label: "Active", value: "active" },
                    { label: "Inactive", value: "inactive" },
                  ]}
                  value={statusFilter}
                  onChange={updateStatusFilter}
                />
              </div>
              <Table
                columns={columns}
                dataSource={filteredEmployees}
                loading={loading}
                locale={{ emptyText: "No employees found." }}
                pagination={{ pageSize: directoryPageSize, showSizeChanger: false }}
                rowKey="id"
                scroll={{ x: 1520 }}
                size="middle"
              />
            </Card>
          </div>
        </main>
      </div>

      <Modal
        className={styles.editorModal}
        destroyOnHidden
        open={modalOpen}
        title={editingEmployee ? "Edit employee" : "Add employee"}
        okText={editingEmployee ? "Save changes" : "Add employee"}
        confirmLoading={submitting}
        onCancel={() => {
          setModalOpen(false);
          form.resetFields();
        }}
        onOk={() => form.submit()}
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark="optional"
          onFinish={(values) => void saveEmployee(values)}
        >
          <Form.Item
            label="Name"
            name="name"
            rules={[
              { required: true, whitespace: true, message: "Enter a name." },
              { max: 100 },
            ]}
          >
            <Input autoComplete="name" />
          </Form.Item>
          <Form.Item label="Phone" name="phone" rules={[{ max: 30 }]}>
            <Input autoComplete="tel" inputMode="tel" />
          </Form.Item>
          <Form.Item
            label="Compensation type"
            name="compensationType"
            rules={[{ required: true, message: "Select a compensation type." }]}
          >
            <Select
              options={[
                { label: "Daily", value: "daily" },
                { label: "Monthly", value: "monthly" },
              ]}
            />
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item
                label="Base salary"
                name="baseSalary"
                rules={[{ required: true, message: "Enter the base salary." }]}
              >
                <InputNumber
                  addonBefore="฿"
                  className={styles.fullWidth}
                  min={0}
                  precision={2}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                label="Commission"
                name="commissionType"
                rules={[
                  {
                    required: true,
                    message: "Select commission eligibility.",
                  },
                ]}
              >
                <Select
                  options={[
                    { label: "None", value: "none" },
                    {
                      label: "Sales buckets",
                      value: "sales_bucket",
                    },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>
          {formCommissionType === "sales_bucket" ? (
            <Row gutter={12}>
              <Col xs={24} sm={8}>
                <Form.Item
                  label="Sales bucket"
                  name="commissionBucketSales"
                  rules={[
                    { required: true, message: "Enter the bucket sales." },
                  ]}
                >
                  <InputNumber
                    addonBefore="฿"
                    className={styles.fullWidth}
                    min={0.01}
                    precision={2}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={8}>
                <Form.Item
                  label="Commission per bucket"
                  name="commissionBucketAmount"
                  rules={[
                    {
                      required: true,
                      message: "Enter the bucket commission.",
                    },
                  ]}
                >
                  <InputNumber
                    addonBefore="฿"
                    className={styles.fullWidth}
                    min={0.01}
                    precision={2}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={8}>
                <Form.Item
                  dependencies={["commissionBucketSales"]}
                  label="Round-up threshold"
                  name="commissionRoundupThreshold"
                  rules={[
                    { required: true, message: "Enter the round-up threshold." },
                    ({ getFieldValue }) => ({
                      validator(_, value: unknown) {
                        const bucketSales = getFieldValue(
                          "commissionBucketSales",
                        ) as unknown;
                        if (
                          value === undefined ||
                          bucketSales === undefined ||
                          (typeof value === "number" &&
                            typeof bucketSales === "number" &&
                            value > 0 &&
                            value < bucketSales)
                        ) {
                          return Promise.resolve();
                        }
                        return Promise.reject(
                          new Error(
                            "Must be greater than 0 and below the sales bucket.",
                          ),
                        );
                      },
                    }),
                  ]}
                >
                  <InputNumber
                    addonBefore="฿"
                    className={styles.fullWidth}
                    min={0.01}
                    precision={2}
                  />
                </Form.Item>
              </Col>
            </Row>
          ) : null}
          <Form.Item
            label="Compensation effective from"
            name="compensationEffectiveFrom"
            extra="A new history row is saved when the pay type, salary, or commission changes."
            rules={[{ required: true, message: "Select an effective date." }]}
          >
            <DatePicker
              className={styles.fullWidth}
              disabledDate={(date) =>
                date.isAfter(dayjs(getBangkokDate()), "day")
              }
              format="YYYY-MM-DD"
            />
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item
                label="Hired date"
                name="hiredDate"
                rules={[{ required: true, message: "Select a hired date." }]}
              >
                <DatePicker className={styles.fullWidth} format="YYYY-MM-DD" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item label="Status" name="status" rules={[{ required: true }]}>
                <Select
                  options={[
                    { label: "Active", value: "active" },
                    { label: "Inactive", value: "inactive" },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>
          {formStatus === "inactive" ? (
            <Form.Item label="Terminated date" name="terminatedDate">
              <DatePicker className={styles.fullWidth} format="YYYY-MM-DD" />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
    </ConfigProvider>
  );
}

function EmployeeCard({ employee, busy, onEdit, onStatusChange }: {
  employee: Employee;
  busy: boolean;
  onEdit: (employee: Employee) => void;
  onStatusChange: (employee: Employee) => Promise<void>;
}) {
  const { compensation } = employee;
  const active = employee.status === "active";
  return (
    <article className={styles.employeeCard} aria-label={employee.name}>
      <div className={styles.employeeCardHeader}>
        <h2>{employee.name}</h2>
        <span className={styles.employeeBadge} data-active={active}>{active ? "Active" : "Inactive"}</span>
      </div>
      <div className={styles.employeeCardActions}>
        {employee.phone ? (
          <a className={styles.employeePhone} href={`tel:${employee.phone}`}>
            <PhoneOutlined /> <span>{employee.phone}</span>
          </a>
        ) : <span className={styles.mobileMuted}>No phone number</span>}
        <Button icon={<EditOutlined />} aria-label={`Edit ${employee.name}`} onClick={() => onEdit(employee)}>Edit</Button>
      </div>
      <details className={styles.employeeDetails}>
        <summary><span>Details</span><DownOutlined aria-hidden="true" /></summary>
        <div className={styles.detailPanel}>
          <dl className={styles.employeeFacts}>
            <div><dt>Hired</dt><dd>{formatDate(employee.hiredDate)}</dd></div>
            {employee.terminatedDate ? <div><dt>Terminated</dt><dd>{formatDate(employee.terminatedDate)}</dd></div> : null}
            <div><dt>Updated</dt><dd>{formatDateTime(employee.updatedAt)}</dd></div>
            <div><dt>Pay type</dt><dd>{compensation ? (compensation.compensationType === "daily" ? "Daily" : "Monthly") : "Not set"}</dd></div>
            <div><dt>Base salary</dt><dd>{formatMoney(compensation?.baseSalary)}{compensation ? <small>From {formatDate(compensation.effectiveFrom)}</small> : null}</dd></div>
            <div className={styles.wideFact}>
              <dt>Commission</dt>
              <dd>{compensation?.commissionType === "sales_bucket" ? (
                <>{formatMoney(compensation.commissionBucketAmount)} per {formatMoney(compensation.commissionBucketSales)}
                  <small>Round at {formatMoney(compensation.commissionRoundupThreshold)}</small></>
              ) : "None"}</dd>
            </div>
            <div className={styles.wideFact}>
              <dt>Employee ID</dt>
              <dd><Text copyable={{ text: employee.id }}>{employee.id}</Text></dd>
            </div>
          </dl>
          <EmployeeStatusAction employee={employee} busy={busy} onConfirm={onStatusChange} showLabel />
        </div>
      </details>
    </article>
  );
}

function EmployeeStatusAction({ employee, busy, onConfirm, showLabel = false }: {
  employee: Employee;
  busy: boolean;
  onConfirm: (employee: Employee) => Promise<void>;
  showLabel?: boolean;
}) {
  const active = employee.status === "active";
  const action = active ? "Deactivate" : "Activate";
  const button = (
    <Button
      aria-label={`${action} ${employee.name}`}
      danger={active}
      icon={active ? <StopOutlined /> : <CheckCircleOutlined />}
      loading={busy}
    >
      {showLabel ? action : null}
    </Button>
  );
  return (
    <Popconfirm
      title={`${action} employee?`}
      description={active ? "The employee remains available for timesheet history." : "The employee can be used for new timesheets again."}
      okText={action}
      classNames={showLabel ? { root: styles.mobileConfirmation } : undefined}
      placement={showLabel ? "topLeft" : undefined}
      onConfirm={() => onConfirm(employee)}
    >
      {showLabel ? button : <Tooltip title={action}>{button}</Tooltip>}
    </Popconfirm>
  );
}

async function requestEmployees(
  url: string,
  init?: RequestInit,
): Promise<EmployeesResponse> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => undefined)) as
    | EmployeesResponse
    | undefined;
  if (!response.ok || !body?.ok) {
    throw new Error(body?.error || `Request failed (${response.status}).`);
  }
  return body;
}

function getBangkokDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatDate(value: string): string {
  return value ? dayjs(value).format("DD MMM YYYY") : "-";
}

function formatDateTime(value: string): string {
  return value ? dayjs(value).format("DD MMM YYYY, HH:mm") : "-";
}

function formatMoney(value: number | undefined): string {
  if (value === undefined) return "-";
  return new Intl.NumberFormat("en-TH", {
    style: "currency",
    currency: "THB",
    minimumFractionDigits: 2,
  }).format(value);
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unexpected error.";
}
